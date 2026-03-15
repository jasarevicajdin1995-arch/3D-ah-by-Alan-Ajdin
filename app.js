import * as THREE from "three";
import { GLTFLoader }     from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { Chess } from "https://cdn.jsdelivr.net/npm/chess.js@1.4.0/+esm";

// ═══════════════════════════════════════════════════════════════
//  GAME STATE
// ═══════════════════════════════════════════════════════════════
const chess = new Chess();
const FILES = ["a","b","c","d","e","f","g","h"];

let selectedSquare    = null;
let legalTargets      = [];
let lastMoveSquares   = [];
let engineBusy        = false;
let engineReady       = false;
let engineStartSent   = false;
let pendingEngineMove = false;
let engineLoadTimer   = null;
let isAnimating       = false;

// ── Undo stack ─────────────────────────────────────────────────
const snapshotStack   = [];          // saved before each player half-move pair
const allPieceObjects = new Set();   // every 3-D piece object ever created

// ── King/Queen template swap flag ──────────────────────────────
let templatesSwapped  = false;

// ── Orbit / rotation ───────────────────────────────────────────
// Initial camera: position(-0.1, 32, 24) lookAt(-0.1, 0, -2)
// Relative to target: (0, 32, 26)  radius≈41.23
const ORBIT_TARGET  = new THREE.Vector3(-0.1, 0, -2);
let orbitRadius     = Math.sqrt(32*32 + 26*26);          // ≈ 41.23
let orbitPhi        = Math.acos(32 / orbitRadius);        // polar from Y
let orbitTheta      = 0;                                  // azimuth
let rotationModeActive = false;
let orbitDragActive    = false;
let orbitLastX = 0, orbitLastY = 0;
const activePointers   = new Map();  // pointerId -> {x,y}
let pinchActive        = false;
let pinchStartDist     = 0;
let pinchStartRadius   = 0;

// ═══════════════════════════════════════════════════════════════
//  DOM
// ═══════════════════════════════════════════════════════════════
const statusTextEl   = document.getElementById("status-text");
const lastMoveEl     = document.getElementById("last-move-text");
const mateBannerEl   = document.getElementById("mate-banner");
const newGameBtn     = document.getElementById("new-game");
const undoBtn        = document.getElementById("undo-btn");
const rotateBtn      = document.getElementById("rotate-btn");
const finishRotateBtn= document.getElementById("finish-rotate-btn");
const undoOverlay    = document.getElementById("undo-overlay");
const rotateOverlay  = document.getElementById("rotate-overlay");
const finishRotateOverlay = document.getElementById("finish-rotate-overlay");
const toggleMusicBtn = document.getElementById("toggle-music");
const prevSongBtn    = document.getElementById("prev-song");
const nextSongBtn    = document.getElementById("next-song");
const songNameEl     = document.getElementById("song-name");
const musicStateEl   = document.getElementById("music-state");
const canvasEl       = document.getElementById("board-canvas");
const boardContainer = document.getElementById("board-container");
const diffBtns       = document.querySelectorAll(".diff-btn");
const capByBlackEl   = document.getElementById("cap-by-black-pieces");
const capByWhiteEl   = document.getElementById("cap-by-white-pieces");

// ═══════════════════════════════════════════════════════════════
//  DIFFICULTY
// ═══════════════════════════════════════════════════════════════
const DIFFICULTY = {
  easy:   { skill: 2,  depth: 5,  label: "🟢 Lako"   },
  medium: { skill: 10, depth: 12, label: "🟡 Srednje" },
  hard:   { skill: 20, depth: 18, label: "🔴 Teško"   },
};
let currentDifficulty = "medium";
diffBtns.forEach(btn => {
  btn.addEventListener("click", () => {
    currentDifficulty = btn.dataset.level;
    diffBtns.forEach(b => b.classList.toggle("active", b === btn));
    if (engine && engineReady)
      engine.postMessage(`setoption name Skill Level value ${DIFFICULTY[currentDifficulty].skill}`);
  });
});

// ═══════════════════════════════════════════════════════════════
//  RENDERER
// ═══════════════════════════════════════════════════════════════
const renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled   = true;
renderer.shadowMap.type      = THREE.PCFSoftShadowMap;
renderer.outputColorSpace    = THREE.SRGBColorSpace;
renderer.toneMapping         = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;

// ═══════════════════════════════════════════════════════════════
//  SCENE + ENVIRONMENT
// ═══════════════════════════════════════════════════════════════
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a0e06);
const pmrem  = new THREE.PMREMGenerator(renderer);
const envMap = pmrem.fromScene(new RoomEnvironment()).texture;
scene.environment = envMap;
pmrem.dispose();

// ═══════════════════════════════════════════════════════════════
//  CAMERA
// ═══════════════════════════════════════════════════════════════
const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 300);
camera.position.set(-0.1, 32, 24);
camera.lookAt(-0.1, 0, -2);

function updateCameraFromOrbit() {
  const sp = Math.sin(orbitPhi), cp = Math.cos(orbitPhi);
  const st = Math.sin(orbitTheta), ct = Math.cos(orbitTheta);
  camera.position.set(
    ORBIT_TARGET.x + orbitRadius * sp * st,
    ORBIT_TARGET.y + orbitRadius * cp,
    ORBIT_TARGET.z + orbitRadius * sp * ct
  );
  camera.lookAt(ORBIT_TARGET);
  camera.updateProjectionMatrix();
}

// ═══════════════════════════════════════════════════════════════
//  LIGHTS
// ═══════════════════════════════════════════════════════════════
scene.add(new THREE.AmbientLight(0xfff4e8, 0.3));
const key = new THREE.DirectionalLight(0xfff8f0, 1.6);
key.position.set(-5, 45, 25);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.camera.near = 1; key.shadow.camera.far = 100;
key.shadow.camera.left = key.shadow.camera.bottom = -16;
key.shadow.camera.right= key.shadow.camera.top    =  16;
key.shadow.bias = -0.0005;
scene.add(key);
const fill = new THREE.DirectionalLight(0x9ab8e0, 0.5);
fill.position.set(10, 20, -20); scene.add(fill);
const rim  = new THREE.DirectionalLight(0xffe0b0, 0.25);
rim.position.set(0, 10, -30);  scene.add(rim);

// ═══════════════════════════════════════════════════════════════
//  GLB COORDINATE SYSTEM
// ═══════════════════════════════════════════════════════════════
const GLB_X0 = -9.68;
const GLB_XS =  2.74;
const GLB_Z0 = -10.36;
const GLB_ZS =  2.76;
const GLB_Y  =  0.0;

function glbPos(sq) {
  const fi = sq.charCodeAt(0) - 97;
  const rk = parseInt(sq[1]);
  return new THREE.Vector3(
    GLB_X0 + fi * GLB_XS,
    GLB_Y,
    GLB_Z0 + (8 - rk) * GLB_ZS
  );
}

// ═══════════════════════════════════════════════════════════════
//  PIECE MATERIALS
// ═══════════════════════════════════════════════════════════════
const MAT_W = new THREE.MeshStandardMaterial({
  color: 0xddd5b8, roughness: 0.14, metalness: 0.35, envMapIntensity: 1.6,
});
const MAT_B = new THREE.MeshStandardMaterial({
  color: 0x5a2d0c, roughness: 0.30, metalness: 0.20, envMapIntensity: 1.0,
});
const MAT_BOARD_BOOST = { envMapIntensity: 0.7 };

// ═══════════════════════════════════════════════════════════════
//  PIECE TRACKING
// ═══════════════════════════════════════════════════════════════
const pieceAtSquare = new Map();
const templates     = { w: {}, b: {} };
const promotionPieces = [];

// ═══════════════════════════════════════════════════════════════
//  GLB LOADING
// ═══════════════════════════════════════════════════════════════
function loadGLB() {
  return new Promise((resolve) => {
    new GLTFLoader().load(
      "./assets/chess-set.glb",
      (gltf) => {
        const root = gltf.scene;
        scene.add(root);

        const pieceMeshes = [];
        root.traverse(obj => {
          if (!obj.isMesh) return;
          const matName = obj.material?.name ?? "";
          obj.castShadow = true; obj.receiveShadow = true;
          if (matName === "aiStandardSurface1") {
            obj.material = MAT_W;
            pieceMeshes.push({ mesh: obj, color: "w" });
          } else if (matName === "aiStandardSurface2") {
            obj.material = MAT_B;
            pieceMeshes.push({ mesh: obj, color: "b" });
          } else {
            if (obj.material) {
              obj.material = obj.material.clone();
              obj.material.envMapIntensity = MAT_BOARD_BOOST.envMapIntensity;
            }
            obj.receiveShadow = true; obj.castShadow = false;
          }
        });

        const initialBoard = chess.board();
        function boardPieceAt(sq) {
          const fi = sq.charCodeAt(0) - 97;
          const ri = 8 - parseInt(sq[1]);
          return initialBoard[ri][fi];
        }

        for (const { mesh, color } of pieceMeshes) {
          const bbox = new THREE.Box3().setFromObject(mesh);
          const cx = (bbox.min.x + bbox.max.x) / 2;
          const cz = (bbox.min.z + bbox.max.z) / 2;

          let bestSq = null, bestDist = Infinity;
          for (let ri = 0; ri < 8; ri++) {
            for (let fi = 0; fi < 8; fi++) {
              const sq  = FILES[fi] + (8 - ri);
              const bp  = boardPieceAt(sq);
              if (!bp || bp.color !== color) continue;
              const pos  = glbPos(sq);
              const dist = Math.hypot(cx - pos.x, cz - pos.z);
              if (dist < bestDist) { bestDist = dist; bestSq = sq; }
            }
          }

          if (!bestSq || bestDist > 2.5) continue;

          const moveable = mesh.parent ?? mesh;
          pieceAtSquare.set(bestSq, moveable);

          const type = boardPieceAt(bestSq).type;
          if (!templates[color][type])
            templates[color][type] = { obj: moveable, homeSq: bestSq };
        }

        resolve();
      },
      undefined,
      (err) => { console.error("GLB load error:", err); resolve(); }
    );
  });
}

// ═══════════════════════════════════════════════════════════════
//  KING / QUEEN VISUAL SWAP
//  The GLB has king-shaped mesh at the queen square and vice-versa.
//  This moves them to their correct squares so the visuals match.
// ═══════════════════════════════════════════════════════════════
function swapKingQueenVisuals() {
  // After loadGLB / rebuildPieceAtSquare:
  //   pieceAtSquare.get('e1') = visual-queen mesh (placed at king square by GLB)
  //   pieceAtSquare.get('d1') = visual-king  mesh (placed at queen square by GLB)
  for (const [kSq, qSq] of [["e1","d1"], ["e8","d8"]]) {
    const wrongAtK = pieceAtSquare.get(kSq);  // visual queen at king square
    const wrongAtQ = pieceAtSquare.get(qSq);  // visual king  at queen square
    if (!wrongAtK || !wrongAtQ) continue;

    movePieceObjTo(wrongAtQ, qSq, kSq);  // visual-king → king square
    movePieceObjTo(wrongAtK, kSq, qSq);  // visual-queen → queen square

    pieceAtSquare.set(kSq, wrongAtQ);    // king square now has king-visual ✓
    pieceAtSquare.set(qSq, wrongAtK);    // queen square now has queen-visual ✓
  }

  // Swap template entries (only once: so promotion clones the right mesh)
  if (!templatesSwapped) {
    [templates.w.k, templates.w.q] = [templates.w.q, templates.w.k];
    [templates.b.k, templates.b.q] = [templates.b.q, templates.b.k];
    templatesSwapped = true;
  }
}

// ═══════════════════════════════════════════════════════════════
//  PIECE MOVEMENT HELPERS
// ═══════════════════════════════════════════════════════════════
function movePieceObjTo(obj, fromSq, toSq) {
  const from = glbPos(fromSq);
  const to   = glbPos(toSq);
  obj.position.x += to.x - from.x;
  obj.position.z += to.z - from.z;
  obj.position.y  = 0;
}

function removePiece(sq) {
  const obj = pieceAtSquare.get(sq);
  if (obj) { obj.visible = false; pieceAtSquare.delete(sq); }
}

function cloneForPromotion(color, type, toSq) {
  const tmpl = templates[color][type];
  if (!tmpl) return null;
  const clone = tmpl.obj.clone(true);
  clone.visible = true;
  const from = glbPos(tmpl.homeSq);
  const to   = glbPos(toSq);
  clone.position.set(to.x - from.x, 0, to.z - from.z);
  clone.traverse(c => {
    if (c.isMesh) { c.material = color === "w" ? MAT_W : MAT_B; c.castShadow = true; }
  });
  scene.add(clone);
  promotionPieces.push(clone);
  allPieceObjects.add(clone);   // track for undo
  return clone;
}

// ═══════════════════════════════════════════════════════════════
//  UNDO SNAPSHOTS
// ═══════════════════════════════════════════════════════════════
function saveSnapshot() {
  const snap = {
    pieceStates: [],
    pieceMapEntries: [...pieceAtSquare.entries()],
    promotionCount: promotionPieces.length,
    lastMoveSquares: [...lastMoveSquares],
  };
  allPieceObjects.forEach(obj => {
    snap.pieceStates.push({
      obj, visible: obj.visible,
      x: obj.position.x, y: obj.position.y, z: obj.position.z,
    });
  });
  snapshotStack.push(snap);
}

function restoreSnapshot(snap) {
  // Remove any promotion pieces added after this snapshot
  while (promotionPieces.length > snap.promotionCount) {
    const p = promotionPieces.pop();
    scene.remove(p);
    allPieceObjects.delete(p);
  }
  // Restore positions + visibility
  snap.pieceStates.forEach(({ obj, visible, x, y, z }) => {
    obj.visible = visible;
    obj.position.set(x, y, z);
  });
  // Restore map
  pieceAtSquare.clear();
  snap.pieceMapEntries.forEach(([sq, obj]) => pieceAtSquare.set(sq, obj));
  lastMoveSquares = [...snap.lastMoveSquares];
}

// ═══════════════════════════════════════════════════════════════
//  CAPTURED PIECES DISPLAY
// ═══════════════════════════════════════════════════════════════
const PIECE_UNICODE = {
  w: { p:'♙', n:'♘', b:'♗', r:'♖', q:'♕', k:'♔' },
  b: { p:'♟', n:'♞', b:'♝', r:'♜', q:'♛', k:'♚' },
};
const PIECE_ORDER = ['q','r','b','n','p'];

function updateCapturedDisplay() {
  const byWhite = {};   // black pieces eaten by white
  const byBlack = {};   // white pieces eaten by black

  for (const mv of chess.history({ verbose: true })) {
    if (!mv.captured) continue;
    const bucket = mv.color === 'w' ? byWhite : byBlack;
    bucket[mv.captured] = (bucket[mv.captured] || 0) + 1;
  }

  function renderBucket(bucket, color) {
    return PIECE_ORDER
      .flatMap(t => Array(bucket[t] || 0).fill(PIECE_UNICODE[color][t]))
      .join('');
  }

  // White ate black pieces → show black symbols
  capByWhiteEl.textContent = renderBucket(byWhite, 'b');
  // Black ate white pieces → show white symbols
  capByBlackEl.textContent = renderBucket(byBlack, 'w');
}

// ═══════════════════════════════════════════════════════════════
//  HIGHLIGHTS
// ═══════════════════════════════════════════════════════════════
const hlMeshes = [];
const SQ_SIZE  = 2.6;
const HL_Y     = 0.5;

function clearHighlights() { hlMeshes.forEach(m => scene.remove(m)); hlMeshes.length = 0; }

function addOverlay(sq, color, opacity) {
  const p = glbPos(sq);
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(SQ_SIZE, SQ_SIZE),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false })
  );
  m.rotation.x = -Math.PI / 2;
  m.position.set(p.x, HL_Y, p.z);
  m.renderOrder = 2;
  scene.add(m); hlMeshes.push(m);
}

function addDot(sq) {
  const p = glbPos(sq);
  const m = new THREE.Mesh(
    new THREE.CircleGeometry(0.55, 16),
    new THREE.MeshBasicMaterial({ color: 0x228844, transparent: true, opacity: 0.78, depthWrite: false })
  );
  m.rotation.x = -Math.PI / 2;
  m.position.set(p.x, HL_Y + 0.05, p.z);
  m.renderOrder = 2;
  scene.add(m); hlMeshes.push(m);
}

function updateHighlights() {
  clearHighlights();
  lastMoveSquares.forEach(sq => addOverlay(sq, 0xddcc22, 0.42));
  if (selectedSquare) {
    addOverlay(selectedSquare, 0x88dd22, 0.52);
    legalTargets.forEach(sq =>
      chess.get(sq) ? addOverlay(sq, 0x22bb44, 0.45) : addDot(sq)
    );
  }
}

// ═══════════════════════════════════════════════════════════════
//  INVISIBLE HIT-TEST SQUARES
// ═══════════════════════════════════════════════════════════════
const hitSquares = new Map();
const hitGeo = new THREE.PlaneGeometry(SQ_SIZE, SQ_SIZE);
const hitMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });

function buildHitSquares() {
  for (let ri = 0; ri < 8; ri++) {
    for (let fi = 0; fi < 8; fi++) {
      const sq = FILES[fi] + (8 - ri);
      const p  = glbPos(sq);
      const m  = new THREE.Mesh(hitGeo, hitMat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(p.x, HL_Y + 0.1, p.z);
      m.userData.square = sq;
      hitSquares.set(sq, m);
      scene.add(m);
    }
  }
}

// ═══════════════════════════════════════════════════════════════
//  RENDER
// ═══════════════════════════════════════════════════════════════
let renderPending = false;

function requestRender() {
  if (renderPending || isAnimating) return;
  renderPending = true;
  requestAnimationFrame(() => { renderer.render(scene, camera); renderPending = false; });
}

function resizeRenderer() {
  const w = boardContainer.clientWidth, h = boardContainer.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  requestRender();
}
new ResizeObserver(resizeRenderer).observe(boardContainer);

// ═══════════════════════════════════════════════════════════════
//  ANIMATION
// ═══════════════════════════════════════════════════════════════
function animateMove(fromSq, toSq, extraObjRemove, onComplete) {
  const obj = pieceAtSquare.get(fromSq);
  if (!obj) { onComplete(); return; }

  if (extraObjRemove) extraObjRemove.visible = false;

  const fromPos = glbPos(fromSq), toPos = glbPos(toSq);
  const dx = toPos.x - fromPos.x, dz = toPos.z - fromPos.z;
  const dist = Math.hypot(dx, dz);
  const ARC  = Math.min(dist * 0.25, 4.0);
  const T    = 320;
  const sx   = obj.position.x, sz = obj.position.z;

  pieceAtSquare.delete(fromSq);
  pieceAtSquare.set(toSq, obj);

  isAnimating = true;
  const t0 = performance.now();

  (function step(now) {
    const raw = Math.min((now - t0) / T, 1);
    const t   = raw < 0.5 ? 2*raw*raw : -1+(4-2*raw)*raw;
    obj.position.set(sx + dx*t, Math.sin(t*Math.PI)*ARC, sz + dz*t);
    renderer.render(scene, camera);
    if (raw < 1) requestAnimationFrame(step);
    else {
      obj.position.set(sx + dx, 0, sz + dz);
      isAnimating = false;
      onComplete();
    }
  })(t0);
}

// ═══════════════════════════════════════════════════════════════
//  BOARD REBUILD (castling, en-passant, promotion)
// ═══════════════════════════════════════════════════════════════
function syncPiecesToBoard() {
  const board = chess.board();
  for (let ri = 0; ri < 8; ri++) {
    for (let fi = 0; fi < 8; fi++) {
      const sq = FILES[fi] + (8 - ri);
      if (!board[ri][fi] && pieceAtSquare.has(sq)) {
        pieceAtSquare.get(sq).visible = false;
        pieceAtSquare.delete(sq);
      }
    }
  }
}

// ═══════════════════════════════════════════════════════════════
//  INTERACTION — PIECE SELECTION
// ═══════════════════════════════════════════════════════════════
const raycaster = new THREE.Raycaster();
const pointer   = new THREE.Vector2();

function handleSquareClick(sq) {
  if (isAnimating || chess.turn() !== "w" || engineBusy || chess.isGameOver()) return;
  const piece = chess.get(sq);

  if (selectedSquare) {
    if (legalTargets.includes(sq))   { executePlayerMove(selectedSquare, sq); return; }
    if (piece?.color === "w")         { selectSquare(sq); return; }
    deselect(); return;
  }
  if (piece?.color === "w") selectSquare(sq);
}

function selectSquare(sq) {
  selectedSquare = sq;
  legalTargets   = chess.moves({ square: sq, verbose: true }).map(m => m.to);
  playLiftSound(); updateHighlights(); requestRender();
}

function deselect() {
  selectedSquare = null; legalTargets = [];
  updateHighlights(); requestRender();
}

function doRaycast(clientX, clientY) {
  const rect = canvasEl.getBoundingClientRect();
  pointer.set(
    ((clientX - rect.left) / rect.width)  *  2 - 1,
    ((clientY - rect.top)  / rect.height) * -2 + 1
  );
  raycaster.setFromCamera(pointer, camera);

  // 1. Pieces first
  const pieceParts = [];
  pieceAtSquare.forEach(obj => obj.traverse(c => { if (c.isMesh) pieceParts.push(c); }));
  const ph = raycaster.intersectObjects(pieceParts);
  if (ph.length) {
    let o = ph[0].object;
    const tracked = new Set(pieceAtSquare.values());
    while (o && !tracked.has(o)) o = o.parent;
    if (o) {
      let sq = null;
      pieceAtSquare.forEach((v,k) => { if (v === o) sq = k; });
      if (sq) { handleSquareClick(sq); return; }
    }
  }

  // 2. Hit-test squares
  const sh = raycaster.intersectObjects([...hitSquares.values()]);
  if (sh.length) handleSquareClick(sh[0].object.userData.square);
}

// ─── Pointer events ─────────────────────────────────────────────
canvasEl.addEventListener("contextmenu", e => e.preventDefault());

canvasEl.addEventListener("pointerdown", e => {
  e.preventDefault(); unlockAudio();
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  const isRightBtn   = e.button === 2;
  const shouldOrbit  = isRightBtn || (rotationModeActive && e.isPrimary && activePointers.size < 2);

  if (shouldOrbit) {
    orbitDragActive = true;
    orbitLastX = e.clientX;
    orbitLastY = e.clientY;
    canvasEl.setPointerCapture(e.pointerId);
    return;
  }

  // Piece click — only when not in rotation mode
  if (!rotationModeActive && !isAnimating && e.button === 0) {
    doRaycast(e.clientX, e.clientY);
  }
});

canvasEl.addEventListener("pointermove", e => {
  const prev = activePointers.get(e.pointerId);
  if (!prev) return;
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  // Two-finger pinch zoom
  if (activePointers.size >= 2) {
    const pts = [...activePointers.values()];
    const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    if (!pinchActive) {
      pinchActive = true;
      pinchStartDist = dist;
      pinchStartRadius = orbitRadius;
    } else {
      orbitRadius = Math.max(14, Math.min(90, pinchStartRadius * (pinchStartDist / dist)));
      updateCameraFromOrbit();
      requestRender();
    }
    return;
  }
  pinchActive = false;

  if (orbitDragActive) {
    const dx = e.clientX - orbitLastX;
    const dy = e.clientY - orbitLastY;
    orbitLastX = e.clientX;
    orbitLastY = e.clientY;
    orbitTheta -= dx * 0.008;
    orbitPhi = Math.max(0.06, Math.min(Math.PI * 0.47, orbitPhi + dy * 0.008));
    updateCameraFromOrbit();
    requestRender();
  }
});

canvasEl.addEventListener("pointerup", e => {
  activePointers.delete(e.pointerId);
  if (activePointers.size < 2) pinchActive = false;
  if (activePointers.size === 0) orbitDragActive = false;
});

canvasEl.addEventListener("pointercancel", e => {
  activePointers.delete(e.pointerId);
  if (activePointers.size === 0) { orbitDragActive = false; pinchActive = false; }
});

// Mouse-wheel zoom (desktop)
canvasEl.addEventListener("wheel", e => {
  e.preventDefault();
  orbitRadius = Math.max(14, Math.min(90, orbitRadius + e.deltaY * 0.05));
  updateCameraFromOrbit();
  requestRender();
}, { passive: false });

// ─── Rotation buttons ──────────────────────────────────────────
function enterRotationMode() {
  rotationModeActive = true;
  boardContainer.classList.add("rotation-active");
  rotateBtn.classList.add("hidden");
  finishRotateBtn.classList.remove("hidden");
  rotateOverlay.classList.add("hidden");
  finishRotateOverlay.classList.remove("hidden");
  deselect();
}

function exitRotationMode() {
  rotationModeActive = false;
  boardContainer.classList.remove("rotation-active");
  rotateBtn.classList.remove("hidden");
  finishRotateBtn.classList.add("hidden");
  rotateOverlay.classList.remove("hidden");
  finishRotateOverlay.classList.add("hidden");
}

rotateBtn.addEventListener("click", () => { unlockAudio(); enterRotationMode(); });
finishRotateBtn.addEventListener("click", () => { unlockAudio(); exitRotationMode(); });
rotateOverlay.addEventListener("click", () => { unlockAudio(); enterRotationMode(); });
finishRotateOverlay.addEventListener("click", () => { unlockAudio(); exitRotationMode(); });

// ═══════════════════════════════════════════════════════════════
//  EXECUTE PLAYER MOVE
// ═══════════════════════════════════════════════════════════════
function executePlayerMove(from, to) {
  // Save snapshot BEFORE modifying anything (for undo)
  saveSnapshot();

  const capturePieceObj = pieceAtSquare.get(to) ?? null;
  const move = chess.move({ from, to, promotion: "q" });
  if (!move) { snapshotStack.pop(); deselect(); return; }

  lastMoveSquares = [from, to];
  selectedSquare  = null; legalTargets = [];
  updateHighlights();
  playMoveSound(!!move.captured);

  animateMove(from, to, capturePieceObj, () => {
    handleSpecialMove(move);
    syncPiecesToBoard();
    updateCapturedDisplay();
    updateAfterMove(move, "Ti");
    if (!chess.isGameOver()) requestEngineMove();
  });
}

function handleSpecialMove(move) {
  // Castling (Rokada)
  if (move.flags.includes("k") || move.flags.includes("q")) {
    const rank  = move.color === "w" ? "1" : "8";
    const kside = move.flags.includes("k");
    const rookFrom = (kside ? "h" : "a") + rank;
    const rookTo   = (kside ? "f" : "d") + rank;
    const rookObj  = pieceAtSquare.get(rookFrom);
    if (rookObj) {
      movePieceObjTo(rookObj, rookFrom, rookTo);
      pieceAtSquare.delete(rookFrom);
      pieceAtSquare.set(rookTo, rookObj);
    }
  }

  // Promotion
  if (move.flags.includes("p")) {
    const pawnObj = pieceAtSquare.get(move.to);
    if (pawnObj) { pawnObj.visible = false; pieceAtSquare.delete(move.to); }
    const newPiece = cloneForPromotion(move.color, move.promotion || "q", move.to);
    if (newPiece) pieceAtSquare.set(move.to, newPiece);
  }
}

// ═══════════════════════════════════════════════════════════════
//  UNDO
// ═══════════════════════════════════════════════════════════════
undoBtn.addEventListener("click", doUndo);
undoOverlay.addEventListener("click", doUndo);

function doUndo() {
  unlockAudio();
  if (isAnimating || engineBusy || snapshotStack.length === 0) return;

  // Determine how many chess half-moves to undo
  // We saved one snapshot per player move (before player moved).
  // If it's now white's turn (player), the sequence was: player→engine.
  // If it's black's turn mid-sequence — shouldn't happen in normal play.
  const hist = chess.history().length;
  if (hist === 0) return;

  const snap = snapshotStack.pop();

  // Undo engine response (black move) if it exists
  if (chess.turn() === "w" && hist >= 2) chess.undo();
  // Undo player move
  if (chess.history().length > 0 || hist === 1) chess.undo();

  restoreSnapshot(snap);

  engineBusy = false; pendingEngineMove = false;
  selectedSquare = null; legalTargets = [];
  mateBannerEl.classList.add("hidden");

  updateCapturedDisplay();
  updateHighlights();
  refreshStatus();
  requestRender();
}

// ═══════════════════════════════════════════════════════════════
//  STOCKFISH ENGINE
// ═══════════════════════════════════════════════════════════════
const engine = (() => {
  try {
    const w = new Worker("./stockfish-worker.js");
    w.onmessage = handleEngineMsg;
    w.onerror   = () => { engineReady = engineBusy = false; setStatus("Stockfish se nije učitao."); };
    engineLoadTimer = setTimeout(() => { if (!engineReady) setStatus("Stockfish se još učitava…"); }, 5000);
    w.postMessage("uci");
    w.postMessage(`setoption name Skill Level value ${DIFFICULTY[currentDifficulty].skill}`);
    w.postMessage("isready");
    engineStartSent = true;
    return w;
  } catch { setStatus("Stockfish nije dostupan."); return null; }
})();

function requestEngineMove() {
  if (!engine) { setStatus("Stockfish nije dostupan."); return; }
  if (!engineReady) {
    pendingEngineMove = true;
    if (!engineStartSent) { engine.postMessage("uci"); engine.postMessage("isready"); engineStartSent = true; }
    setStatus("Stockfish se priprema…"); return;
  }
  pendingEngineMove = false; engineBusy = true;
  setStatus("Stockfish razmišlja…");
  engine.postMessage("ucinewgame");
  engine.postMessage(`position fen ${chess.fen()}`);
  engine.postMessage(`go depth ${DIFFICULTY[currentDifficulty].depth}`);
}

function handleEngineMsg(event) {
  const text = (typeof event.data === "string") ? event.data.trim() : "";
  if (!text) return;
  if (text === "uciok")   { engineStartSent = true; return; }
  if (text === "readyok") {
    engineReady = true;
    engine.postMessage(`setoption name Skill Level value ${DIFFICULTY[currentDifficulty].skill}`);
    if (engineLoadTimer) { clearTimeout(engineLoadTimer); engineLoadTimer = null; }
    if (pendingEngineMove && chess.turn() === "b" && !chess.isGameOver()) requestEngineMove();
    else refreshStatus(); return;
  }
  if (text.startsWith("bestmove ")) {
    engineBusy = false;
    const bm = text.split(/\s+/)[1];
    if (!bm || bm === "(none)") { refreshStatus(); return; }
    const from = bm.slice(0,2), to = bm.slice(2,4), pro = bm.slice(4,5)||"q";

    const capturePieceObj = pieceAtSquare.get(to) ?? null;
    const move = chess.move({ from, to, promotion: pro });
    if (!move) { refreshStatus(); return; }

    lastMoveSquares = [from, to];
    playMoveSound(!!move.captured);

    animateMove(from, to, capturePieceObj, () => {
      handleSpecialMove(move);
      syncPiecesToBoard();
      updateCapturedDisplay();
      updateAfterMove(move, "Stockfish");
    });
    updateHighlights(); requestRender();
  }
}

// ═══════════════════════════════════════════════════════════════
//  STATUS
// ═══════════════════════════════════════════════════════════════
function setStatus(msg) { statusTextEl.textContent = msg; }

function updateAfterMove(move, actor) {
  lastMoveEl.textContent = `${actor}: ${move.san || move.from+"→"+move.to}`;
  mateBannerEl.classList.add("hidden");
  if (chess.isCheckmate()) {
    const won = actor === "Ti";
    mateBannerEl.textContent = won ? "Mat! Pobijedio si! 🏆" : "Mat! Izgubio si.";
    mateBannerEl.classList.remove("hidden");
    setStatus(won ? "Čestitamo! Pobijedio si Stockfish!" : "Mat! Stockfish je pobijedio."); return;
  }
  if (chess.isStalemate()) { setStatus("Pat! Remi."); return; }
  if (chess.isDraw())      { setStatus("Remi! Partija je završena izjednačeno."); return; }
  if (chess.isCheck())     { setStatus(actor==="Ti" ? "Šah! Stockfish je u šahu." : "Šah! Ti si u šahu."); return; }
  refreshStatus();
}

function refreshStatus() {
  if (chess.isGameOver()) return;
  if (chess.turn()==="w") setStatus("Tvoj potez. Bijeli igraju.");
  else if (engineBusy)    setStatus("Stockfish razmišlja…");
  else if (engineReady)   setStatus("Stockfish je na potezu.");
  else                    setStatus("Stockfish se priprema…");
}

// ═══════════════════════════════════════════════════════════════
//  NEW GAME
// ═══════════════════════════════════════════════════════════════
newGameBtn.addEventListener("click", () => {
  unlockAudio();

  promotionPieces.forEach(p => scene.remove(p));
  promotionPieces.length = 0;

  pieceAtSquare.forEach(obj => { obj.position.set(0,0,0); obj.visible = true; });
  pieceAtSquare.clear();

  for (const color of ["w","b"])
    for (const type of ["k","q","b","n","r","p"]) {
      const tmpl = templates[color][type];
      if (tmpl) tmpl.obj.visible = true;
    }

  scene.traverse(obj => {
    if (!obj.isMesh) return;
    const isPiece = obj.material === MAT_W || obj.material === MAT_B;
    if (isPiece) {
      const g = obj.parent ?? obj;
      g.position.set(0,0,0); g.visible = true;
    }
  });

  chess.reset();
  rebuildPieceAtSquare();
  swapKingQueenVisuals();          // fix king/queen visuals

  // Re-collect all piece objects for the fresh game
  allPieceObjects.clear();
  pieceAtSquare.forEach(obj => allPieceObjects.add(obj));

  snapshotStack.length = 0;        // clear undo history

  selectedSquare = null; legalTargets = []; lastMoveSquares = [];
  engineBusy = false; pendingEngineMove = false;
  mateBannerEl.classList.add("hidden");
  lastMoveEl.textContent = "Još nema poteza.";
  updateCapturedDisplay();

  if (engine) { engineReady = false; engine.postMessage("uci"); engine.postMessage("isready"); }
  setStatus("Nova partija. Ti si bijeli.");
  updateHighlights(); requestRender();
});

function rebuildPieceAtSquare() {
  pieceAtSquare.clear();
  const initialBoard = chess.board();
  function boardPieceAt(sq) {
    const fi = sq.charCodeAt(0) - 97;
    const ri = 8 - parseInt(sq[1]);
    return initialBoard[ri][fi];
  }
  const used = new Set();
  scene.traverse(obj => {
    if (!obj.isMesh) return;
    const isPiece = obj.material === MAT_W || obj.material === MAT_B;
    if (!isPiece) return;
    const color = obj.material === MAT_W ? "w" : "b";
    const moveable = obj.parent ?? obj;
    if (used.has(moveable)) return;
    const bbox = new THREE.Box3().setFromObject(obj);
    const cx = (bbox.min.x + bbox.max.x) / 2;
    const cz = (bbox.min.z + bbox.max.z) / 2;
    let bestSq = null, bestDist = Infinity;
    for (let ri = 0; ri < 8; ri++)
      for (let fi = 0; fi < 8; fi++) {
        const sq = FILES[fi] + (8-ri);
        const bp = boardPieceAt(sq);
        if (!bp || bp.color !== color || pieceAtSquare.has(sq)) continue;
        const p = glbPos(sq);
        const d = Math.hypot(cx - p.x, cz - p.z);
        if (d < bestDist) { bestDist = d; bestSq = sq; }
      }
    if (bestSq && bestDist < 2.5) { pieceAtSquare.set(bestSq, moveable); used.add(moveable); }
  });
}

// ═══════════════════════════════════════════════════════════════
//  AUDIO
// ═══════════════════════════════════════════════════════════════
let audioCtx = null, sfxGain = null, audioReady = false;

function unlockAudio() {
  if (audioReady) { if (audioCtx.state === "suspended") audioCtx.resume(); return; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  audioCtx = new AC(); sfxGain = audioCtx.createGain();
  sfxGain.gain.value = 0.72; sfxGain.connect(audioCtx.destination);
  audioReady = true;
  if (audioCtx.state === "suspended") audioCtx.resume();
  if (musicEnabled && songs.length) playCurrentSong();
}

function playMoveSound(isCapture = false) {
  if (!audioCtx) return;
  const now = audioCtx.currentTime, len = isCapture ? 0.20 : 0.14;
  const sz  = Math.ceil(audioCtx.sampleRate*(len+0.05));
  const buf = audioCtx.createBuffer(1,sz,audioCtx.sampleRate);
  const d   = buf.getChannelData(0); for (let i=0;i<sz;i++) d[i]=Math.random()*2-1;
  const noise = audioCtx.createBufferSource(); noise.buffer = buf;
  const bp = audioCtx.createBiquadFilter(); bp.type="bandpass"; bp.frequency.value=isCapture?700:480; bp.Q.value=2.5;
  const lp = audioCtx.createBiquadFilter(); lp.type="lowpass"; lp.frequency.value=2400;
  const g  = audioCtx.createGain();
  g.gain.setValueAtTime(0,now); g.gain.linearRampToValueAtTime(isCapture?1.0:0.85,now+0.004);
  g.gain.exponentialRampToValueAtTime(0.001,now+len);
  const echo = audioCtx.createDelay(); echo.delayTime.value=0.024;
  const eg   = audioCtx.createGain(); eg.gain.setValueAtTime(0,now);
  eg.gain.linearRampToValueAtTime(0.28,now+0.028);
  eg.gain.exponentialRampToValueAtTime(0.001,now+len+0.07);
  noise.connect(bp); bp.connect(lp); lp.connect(g); g.connect(sfxGain);
  bp.connect(echo); echo.connect(eg); eg.connect(sfxGain);
  noise.start(now); noise.stop(now+len+0.1);
}

function playLiftSound() {
  if (!audioCtx) return;
  const now=audioCtx.currentTime, sz=Math.ceil(audioCtx.sampleRate*0.060);
  const buf=audioCtx.createBuffer(1,sz,audioCtx.sampleRate); const d=buf.getChannelData(0);
  for(let i=0;i<sz;i++) d[i]=Math.random()*2-1;
  const noise=audioCtx.createBufferSource(); noise.buffer=buf;
  const bp=audioCtx.createBiquadFilter(); bp.type="bandpass"; bp.frequency.value=920; bp.Q.value=3.2;
  const g=audioCtx.createGain(); g.gain.setValueAtTime(0,now);
  g.gain.linearRampToValueAtTime(0.38,now+0.003); g.gain.exponentialRampToValueAtTime(0.001,now+0.060);
  noise.connect(bp); bp.connect(g); g.connect(sfxGain); noise.start(now); noise.stop(now+0.07);
}

// ═══════════════════════════════════════════════════════════════
//  MUSIC
// ═══════════════════════════════════════════════════════════════
let songs=[],currentIdx=0,musicEnabled=true,musicAudio=null,musicStarted=false;

async function loadSongs() {
  try {
    const res = await fetch("./assets/music/songs.json");
    if (res.ok) songs = await res.json();
    else throw new Error();
  } catch {
    try {
      const res2 = await fetch("/api/songs");
      if (res2.ok) songs = await res2.json();
    } catch { songs = []; }
  }
  if (!songs.length) {
    songNameEl.textContent="Uredi songs.json za muziku";
    prevSongBtn.disabled=nextSongBtn.disabled=true;
    musicStateEl.textContent=""; return;
  }
  for (let i=songs.length-1;i>0;i--) { const j=Math.floor(Math.random()*(i+1)); [songs[i],songs[j]]=[songs[j],songs[i]]; }
  currentIdx=0; updateSongDisplay();
  if (audioReady && musicEnabled) playCurrentSong();
}
function updateSongDisplay() {
  if (!songs.length) return;
  songNameEl.textContent=songs[currentIdx].name;
  musicStateEl.textContent=musicEnabled?(musicStarted?"▶ svira":"▶ čeka klik"):"⏸ pauza";
}
function playCurrentSong() {
  if (!songs.length) return;
  if (!musicAudio) {
    musicAudio=new Audio(); musicAudio.volume=0.50;
    musicAudio.addEventListener("ended",()=>{ currentIdx=(currentIdx+1)%songs.length; playCurrentSong(); });
  }
  musicAudio.src=songs[currentIdx].file; musicAudio.load();
  musicAudio.play().then(()=>{ musicStarted=true; updateSongDisplay(); }).catch(()=>{});
}
function stopCurrentSong() { if (musicAudio) { musicAudio.pause(); musicAudio.currentTime=0; } musicStarted=false; }

prevSongBtn.addEventListener("click",()=>{ unlockAudio(); currentIdx=((currentIdx-1)+songs.length)%songs.length; if(musicEnabled&&songs.length){stopCurrentSong();playCurrentSong();}else updateSongDisplay(); });
nextSongBtn.addEventListener("click",()=>{ unlockAudio(); currentIdx=(currentIdx+1)%songs.length; if(musicEnabled&&songs.length){stopCurrentSong();playCurrentSong();}else updateSongDisplay(); });
toggleMusicBtn.addEventListener("click",()=>{ unlockAudio(); musicEnabled=!musicEnabled; toggleMusicBtn.textContent=musicEnabled?"Muzika: uključena":"Muzika: isključena"; if(musicEnabled&&songs.length)playCurrentSong();else stopCurrentSong(); updateSongDisplay(); });

// ═══════════════════════════════════════════════════════════════
//  INIT
// ═══════════════════════════════════════════════════════════════
async function init() {
  resizeRenderer();
  setStatus("Učitavanje 3D modela…");
  await loadGLB();
  buildHitSquares();

  // Fix king/queen swap
  swapKingQueenVisuals();

  // Collect all piece objects for undo tracking
  allPieceObjects.clear();
  pieceAtSquare.forEach(obj => allPieceObjects.add(obj));

  updateCapturedDisplay();
  updateHighlights();
  refreshStatus();
  loadSongs();
  requestRender();
}

init();
