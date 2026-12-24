import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { AlertTriangle, Box, RotateCcw, Spline } from 'lucide-react';
import {
  FINGERTIP_INDICES,
  HAND_CONNECTIONS,
  HAND_ROLE_STYLES,
  PALM_TRIANGLES,
  getProcessedHand,
  type HandRole,
  type ProcessedFrame,
  type ProcessedHand,
} from '../types/motion';

interface HandScene3DProps {
  activeFrame: ProcessedFrame | null;
  trailFrames: ProcessedFrame[];
  hasExtractedData: boolean;
  showTrails: boolean;
  onToggleTrails: () => void;
}

interface HandRig {
  role: HandRole;
  group: THREE.Group;
  jointMeshes: THREE.Mesh[];
  jointMat: THREE.MeshStandardMaterial;
  wristCollar: THREE.Mesh;
  boneMeshes: THREE.Mesh[];
  palmGeometry: THREE.BufferGeometry;
  palmPositions: Float32Array;
  palmMesh: THREE.Mesh;
  palmMat: THREE.MeshStandardMaterial;
  anchorPin: THREE.Mesh;
  anchorDropLine: THREE.Line;
  anchorDropPositions: Float32Array;
  trailLines: THREE.Line[];
  trailBuffers: Float32Array[];
}

const WORLD_SCALE = 10;
const MAX_TRAIL_VERTS = 6;
const DEFAULT_CAM_POS = new THREE.Vector3(0, 0.9, 6.8);
const DEFAULT_TARGET = new THREE.Vector3(0, 0, 0);
const FLOOR_Y = -2.0;

// Reusable scratch math objects (zero allocations per frame)
const _vA = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _quat = new THREE.Quaternion();
const _jointCoords: THREE.Vector3[] = Array.from({ length: 21 }, () => new THREE.Vector3());

function detectSoftwareWebGL(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const rendererName = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(rendererName);
  } catch {
    return true;
  }
}

function createCubeReference(): THREE.Group {
  const cubeGroup = new THREE.Group();
  const size = 1.15;

  // Subtle translucent inner volume so hands read clearly in front & behind
  const coreGeo = new THREE.BoxGeometry(size * 0.985, size * 0.985, size * 0.985);
  const coreMat = new THREE.MeshStandardMaterial({
    color: 0x1c2028,
    roughness: 0.78,
    metalness: 0.1,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
  });
  const coreMesh = new THREE.Mesh(coreGeo, coreMat);
  cubeGroup.add(coreMesh);

  // Outer crisp wireframe edges
  const edgesGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(size, size, size));
  const edgesMat = new THREE.LineBasicMaterial({
    color: 0x8e95a2,
    transparent: true,
    opacity: 0.48,
  });
  cubeGroup.add(new THREE.LineSegments(edgesGeo, edgesMat));

  // Internal 3x3 grid lines on all 6 faces
  const lineVerts: number[] = [];
  const half = size / 2;
  const third = size / 3;
  const offsets = [-half + third, half - third];

  for (const off of offsets) {
    // +Z and -Z faces
    for (const s of [-half, half]) {
      lineVerts.push(off, -half, s, off, half, s);
      lineVerts.push(-half, off, s, half, off, s);
    }
    // +X and -X faces
    for (const s of [-half, half]) {
      lineVerts.push(s, off, -half, s, off, half);
      lineVerts.push(s, -half, off, s, half, off);
    }
    // +Y and -Y faces
    for (const s of [-half, half]) {
      lineVerts.push(off, s, -half, off, s, half);
      lineVerts.push(-half, s, off, half, s, off);
    }
  }

  const gridGeo = new THREE.BufferGeometry();
  gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(lineVerts, 3));
  const gridMat = new THREE.LineBasicMaterial({
    color: 0x6e7684,
    transparent: true,
    opacity: 0.28,
  });
  cubeGroup.add(new THREE.LineSegments(gridGeo, gridMat));

  // Slight natural solver viewing tilt
  cubeGroup.rotation.set(0.28, -0.35, 0);
  cubeGroup.position.set(0, -0.05, 0);
  return cubeGroup;
}

function createHandRig(role: HandRole, hexColor: number, isSoftwareGl: boolean): HandRig {
  const group = new THREE.Group();
  group.visible = false;

  const jointMat = new THREE.MeshStandardMaterial({
    color: hexColor,
    metalness: 0.42,
    roughness: 0.28,
    transparent: true,
    opacity: 1,
  });

  const tipMat = new THREE.MeshStandardMaterial({
    color: 0xeceef1,
    metalness: 0.35,
    roughness: 0.25,
  });

  const boneMat = new THREE.MeshStandardMaterial({
    color: 0x353b45,
    metalness: 0.08,
    roughness: 0.72,
  });

  const palmMat = new THREE.MeshStandardMaterial({
    color: hexColor,
    metalness: 0.1,
    roughness: 0.65,
    transparent: true,
    opacity: 0.22,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  const collarMat = new THREE.MeshStandardMaterial({
    color: 0x20242b,
    metalness: 0.65,
    roughness: 0.32,
  });

  const segs = isSoftwareGl ? 10 : 16;
  const wristGeo = new THREE.SphereGeometry(0.115, segs, segs);
  const knuckleGeo = new THREE.SphereGeometry(0.072, segs, segs);
  const jointGeo = new THREE.SphereGeometry(0.056, segs, segs);
  const tipGeo = new THREE.SphereGeometry(0.064, segs, segs);

  const jointMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < 21; i++) {
    const isWrist = i === 0;
    const isKnuckle = i === 1 || i === 5 || i === 9 || i === 13 || i === 17;
    const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
    const geo = isWrist ? wristGeo : isTip ? tipGeo : isKnuckle ? knuckleGeo : jointGeo;
    const mesh = new THREE.Mesh(geo, isTip ? tipMat : jointMat);
    mesh.castShadow = !isSoftwareGl;
    mesh.receiveShadow = !isSoftwareGl;
    group.add(mesh);
    jointMeshes.push(mesh);
  }

  const collarGeo = new THREE.TorusGeometry(0.145, 0.022, 8, isSoftwareGl ? 14 : 24);
  const wristCollar = new THREE.Mesh(collarGeo, collarMat);
  wristCollar.castShadow = !isSoftwareGl;
  group.add(wristCollar);

  const boneGeo = new THREE.CylinderGeometry(0.036, 0.05, 1, isSoftwareGl ? 8 : 12);
  const boneMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < HAND_CONNECTIONS.length; i++) {
    const bone = new THREE.Mesh(boneGeo, boneMat);
    bone.castShadow = !isSoftwareGl;
    group.add(bone);
    boneMeshes.push(bone);
  }

  const palmPositions = new Float32Array(PALM_TRIANGLES.length * 3 * 3);
  const palmGeometry = new THREE.BufferGeometry();
  palmGeometry.setAttribute('position', new THREE.BufferAttribute(palmPositions, 3));
  const palmMesh = new THREE.Mesh(palmGeometry, palmMat);
  palmMesh.renderOrder = 1;
  group.add(palmMesh);

  const pinGeo = new THREE.RingGeometry(0.08, 0.14, 24);
  pinGeo.rotateX(-Math.PI / 2);
  const pinMat = new THREE.MeshBasicMaterial({
    color: hexColor,
    transparent: true,
    opacity: 0.45,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const anchorPin = new THREE.Mesh(pinGeo, pinMat);
  anchorPin.position.y = FLOOR_Y + 0.015;
  group.add(anchorPin);

  const anchorDropPositions = new Float32Array(6);
  const dropGeo = new THREE.BufferGeometry();
  dropGeo.setAttribute('position', new THREE.BufferAttribute(anchorDropPositions, 3));
  const dropMat = new THREE.LineBasicMaterial({
    color: hexColor,
    transparent: true,
    opacity: 0.25,
  });
  const anchorDropLine = new THREE.Line(dropGeo, dropMat);
  group.add(anchorDropLine);

  // Reusable 3D fingertip motion trail lines (attached directly to rig group)
  const trailLines: THREE.Line[] = [];
  const trailBuffers: Float32Array[] = [];
  const trailMat = new THREE.LineBasicMaterial({
    color: hexColor,
    transparent: true,
    opacity: 0.72,
  });
  for (let i = 0; i < FINGERTIP_INDICES.length; i++) {
    const buf = new Float32Array(MAX_TRAIL_VERTS * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(buf, 3));
    geo.setDrawRange(0, 0);
    const line = new THREE.Line(geo, trailMat);
    line.frustumCulled = false;
    group.add(line);
    trailLines.push(line);
    trailBuffers.push(buf);
  }

  return {
    role,
    group,
    jointMeshes,
    jointMat,
    wristCollar,
    boneMeshes,
    palmGeometry,
    palmPositions,
    palmMesh,
    palmMat,
    anchorPin,
    anchorDropLine,
    anchorDropPositions,
    trailLines,
    trailBuffers,
  };
}

function updateHandRigFromData(
  rig: HandRig,
  hand: ProcessedHand | null,
  trailFrames: ProcessedFrame[],
  showTrails: boolean
): void {
  if (!hand || hand.worldLandmarks.length < 21) {
    rig.group.visible = false;
    return;
  }

  rig.group.visible = true;
  const { worldLandmarks, approxWristOffset, status, jumpWarning } = hand;

  // Visual distinction: interpolated is slightly translucent; jump flashes coral tint
  rig.jointMat.opacity = status === 'interpolated' ? 0.65 : 1.0;
  rig.palmMat.opacity = status === 'interpolated' ? 0.12 : 0.22;
  rig.jointMat.color.setHex(
    jumpWarning ? 0xe06c75 : HAND_ROLE_STYLES[rig.role].num
  );

  for (let i = 0; i < 21; i++) {
    const lm = worldLandmarks[i];
    _jointCoords[i].set(
      lm.x * WORLD_SCALE + approxWristOffset.x,
      -lm.y * WORLD_SCALE + approxWristOffset.y,
      -lm.z * WORLD_SCALE + approxWristOffset.z
    );
    rig.jointMeshes[i].position.copy(_jointCoords[i]);
  }

  rig.wristCollar.position.copy(_jointCoords[0]);
  _dir.subVectors(_jointCoords[9], _jointCoords[0]);
  if (_dir.lengthSq() > 1e-6) {
    _dir.normalize();
    _quat.setFromUnitVectors(_vA.set(0, 0, 1), _dir);
    rig.wristCollar.quaternion.copy(_quat);
  }

  for (let i = 0; i < HAND_CONNECTIONS.length; i++) {
    const [aIdx, bIdx] = HAND_CONNECTIONS[i];
    const pA = _jointCoords[aIdx];
    const pB = _jointCoords[bIdx];
    const bone = rig.boneMeshes[i];

    _mid.addVectors(pA, pB).multiplyScalar(0.5);
    _dir.subVectors(pB, pA);
    const len = _dir.length();

    if (len < 1e-5) {
      bone.visible = false;
      continue;
    }

    bone.visible = true;
    bone.position.copy(_mid);
    bone.scale.set(1, len, 1);
    _dir.divideScalar(len);
    _quat.setFromUnitVectors(_up, _dir);
    bone.quaternion.copy(_quat);
  }

  const posAttr = rig.palmGeometry.getAttribute('position') as THREE.BufferAttribute;
  let offset = 0;
  for (let i = 0; i < PALM_TRIANGLES.length; i++) {
    const [a, b, c] = PALM_TRIANGLES[i];
    const pA = _jointCoords[a];
    const pB = _jointCoords[b];
    const pC = _jointCoords[c];
    rig.palmPositions[offset++] = pA.x;
    rig.palmPositions[offset++] = pA.y;
    rig.palmPositions[offset++] = pA.z;
    rig.palmPositions[offset++] = pB.x;
    rig.palmPositions[offset++] = pB.y;
    rig.palmPositions[offset++] = pB.z;
    rig.palmPositions[offset++] = pC.x;
    rig.palmPositions[offset++] = pC.y;
    rig.palmPositions[offset++] = pC.z;
  }
  posAttr.needsUpdate = true;
  rig.palmGeometry.computeVertexNormals();

  const wrist = _jointCoords[0];
  rig.anchorPin.position.set(wrist.x, FLOOR_Y + 0.015, wrist.z);

  const dropAttr = rig.anchorDropLine.geometry.getAttribute('position') as THREE.BufferAttribute;
  rig.anchorDropPositions[0] = wrist.x;
  rig.anchorDropPositions[1] = wrist.y;
  rig.anchorDropPositions[2] = wrist.z;
  rig.anchorDropPositions[3] = wrist.x;
  rig.anchorDropPositions[4] = FLOOR_Y + 0.015;
  rig.anchorDropPositions[5] = wrist.z;
  dropAttr.needsUpdate = true;

  // Update 3D fingertip motion trail lines
  for (let tIdx = 0; tIdx < FINGERTIP_INDICES.length; tIdx++) {
    const tipLmIdx = FINGERTIP_INDICES[tIdx];
    const line = rig.trailLines[tIdx];
    const buf = rig.trailBuffers[tIdx];

    if (!showTrails || trailFrames.length < 2) {
      line.geometry.setDrawRange(0, 0);
      continue;
    }

    let count = 0;
    const startIdx = Math.max(0, trailFrames.length - MAX_TRAIL_VERTS);
    for (let f = startIdx; f < trailFrames.length; f++) {
      const h = getProcessedHand(trailFrames[f], rig.role);
      const lm = h?.worldLandmarks[tipLmIdx];
      if (!h || !lm) continue;
      buf[count * 3] = lm.x * WORLD_SCALE + h.approxWristOffset.x;
      buf[count * 3 + 1] = -lm.y * WORLD_SCALE + h.approxWristOffset.y;
      buf[count * 3 + 2] = -lm.z * WORLD_SCALE + h.approxWristOffset.z;
      count++;
    }
    const attr = line.geometry.getAttribute('position') as THREE.BufferAttribute;
    attr.needsUpdate = true;
    line.geometry.setDrawRange(0, count);
  }
}

export function HandScene3D({
  activeFrame,
  trailFrames,
  hasExtractedData,
  showTrails,
  onToggleTrails,
}: HandScene3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef({ activeFrame, trailFrames, showTrails, showCube: true });
  const requestRenderRef = useRef<(() => void) | null>(null);
  const triggerResetRef = useRef<(() => void) | null>(null);
  const [showCube, setShowCube] = useState(true);
  const [webglError, setWebglError] = useState<string | null>(null);

  stateRef.current = { activeFrame, trailFrames, showTrails, showCube };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareWebGL();
    let renderer: THREE.WebGLRenderer;

    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglError('WebGL is unavailable in this browser or graphics context.');
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const initW = Math.max(1, container.clientWidth);
    const initH = Math.max(1, container.clientHeight);
    renderer.setSize(initW, initH);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x13161b);
    scene.fog = new THREE.FogExp2(0x13161b, 0.038);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    pmremGenerator.dispose();

    const camera = new THREE.PerspectiveCamera(40, initW / initH, 0.08, 80);
    camera.position.copy(DEFAULT_CAM_POS);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.08;
    controls.minDistance = 2.0;
    controls.maxDistance = 16.0;
    controls.maxPolarAngle = Math.PI * 0.92;
    controls.target.copy(DEFAULT_TARGET);
    controls.update();

    // Warm/cool 3-point studio lighting rig
    scene.add(new THREE.HemisphereLight(0xa7c4eb, 0x1c2028, 0.95));

    const keyLight = new THREE.DirectionalLight(0xfff0da, 2.2);
    keyLight.position.set(4.5, 7.5, 5.5);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 22;
    keyLight.shadow.camera.left = -5.5;
    keyLight.shadow.camera.right = 5.5;
    keyLight.shadow.camera.top = 5.5;
    keyLight.shadow.camera.bottom = -5.5;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x91baf4, 1.0);
    rimLight.position.set(-5.0, 3.0, -5.0);
    scene.add(rimLight);

    // Subtle dark charcoal studio floor & grid
    const floorGeo = new THREE.PlaneGeometry(40, 40);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x16191f,
      roughness: 0.92,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.position.y = FLOOR_Y;
    floorMesh.receiveShadow = !isSoftwareGl;
    scene.add(floorMesh);

    const grid = new THREE.GridHelper(16, 16, 0x353c48, 0x222730);
    grid.position.y = FLOOR_Y + 0.004;
    if (Array.isArray(grid.material)) {
      grid.material.forEach((m) => {
        m.transparent = true;
        m.opacity = 0.55;
      });
    } else {
      grid.material.transparent = true;
      grid.material.opacity = 0.55;
    }
    scene.add(grid);

    // Optional wireframe 3x3 cube reference positioned between the hands
    const cubeRef = createCubeReference();
    scene.add(cubeRef);

    // Reusable Left & Right composite hand rigs
    const leftRig = createHandRig('Left', HAND_ROLE_STYLES.Left.num, isSoftwareGl);
    const rightRig = createHandRig('Right', HAND_ROLE_STYLES.Right.num, isSoftwareGl);
    scene.add(leftRig.group, rightRig.group);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    let resetActive = false;
    let lastTransitionMs = performance.now();
    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let disposed = false;

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (typeof gl.fenceSync === 'function') {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) {
            if (sync) gl.deleteSync(sync);
            return;
          }
          const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
          if (status === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 80);
          }
        };
        frameId = window.setTimeout(poll, 5);
      } else {
        frameId = window.setTimeout(cb, 80);
      }
    };

    const syncScene = () => {
      const st = stateRef.current;
      cubeRef.visible = st.showCube;
      updateHandRigFromData(leftRig, st.activeFrame?.left ?? null, st.trailFrames, st.showTrails);
      updateHandRigFromData(rightRig, st.activeFrame?.right ?? null, st.trailFrames, st.showTrails);
    };

    const requestRender = () => {
      if (disposed) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = window.requestAnimationFrame(() => {
        if (disposed) return;
        renderDirty = false;

        syncScene();

        let keepAnimating = false;
        if (resetActive) {
          const now = performance.now();
          const dt = Math.min(0.1, (now - lastTransitionMs) / 1000);
          lastTransitionMs = now;
          const lambda = 9;
          camera.position.x = THREE.MathUtils.damp(camera.position.x, DEFAULT_CAM_POS.x, lambda, dt);
          camera.position.y = THREE.MathUtils.damp(camera.position.y, DEFAULT_CAM_POS.y, lambda, dt);
          camera.position.z = THREE.MathUtils.damp(camera.position.z, DEFAULT_CAM_POS.z, lambda, dt);
          controls.target.x = THREE.MathUtils.damp(controls.target.x, DEFAULT_TARGET.x, lambda, dt);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, DEFAULT_TARGET.y, lambda, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, DEFAULT_TARGET.z, lambda, dt);

          if (
            camera.position.distanceTo(DEFAULT_CAM_POS) < 0.01 &&
            controls.target.distanceTo(DEFAULT_TARGET) < 0.01
          ) {
            camera.position.copy(DEFAULT_CAM_POS);
            controls.target.copy(DEFAULT_TARGET);
            resetActive = false;
          } else {
            keepAnimating = true;
          }
        }

        controls.update();
        renderer.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (renderDirty || keepAnimating) requestRender();
        };

        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    };

    requestRenderRef.current = requestRender;
    triggerResetRef.current = () => {
      if (isSoftwareGl) {
        camera.position.copy(DEFAULT_CAM_POS);
        controls.target.copy(DEFAULT_TARGET);
        controls.update();
        resetActive = false;
        requestRender();
        return;
      }
      resetActive = true;
      lastTransitionMs = performance.now();
      requestRender();
    };

    const onControlStart = () => {
      resetActive = false;
    };
    const onControlChange = () => requestRender();
    controls.addEventListener('start', onControlStart);
    controls.addEventListener('change', onControlChange);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglError('The 3D graphics context was lost. Attempting to restore…');
    };
    const onContextRestored = () => {
      setWebglError(null);
      requestRender();
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(1, Math.floor(entry.contentRect.width));
      const h = Math.max(1, Math.floor(entry.contentRect.height));
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    });
    ro.observe(container);

    requestRender();

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      ro.disconnect();
      controls.removeEventListener('start', onControlStart);
      controls.removeEventListener('change', onControlChange);
      controls.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);

      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.geometry.dispose();
          if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
          else mesh.material.dispose();
        } else if ((obj as THREE.Line).isLine || (obj as THREE.LineSegments).isLineSegments) {
          const line = obj as THREE.Line;
          line.geometry.dispose();
          if (Array.isArray(line.material)) line.material.forEach((m) => m.dispose());
          else line.material.dispose();
        }
      });

      envTarget.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      requestRenderRef.current = null;
      triggerResetRef.current = null;
    };
  }, []);

  useEffect(() => {
    requestRenderRef.current?.();
  }, [activeFrame, trailFrames, showTrails, showCube]);

  const activeCount = (activeFrame?.left ? 1 : 0) + (activeFrame?.right ? 1 : 0);

  return (
    <section
      id="view-3d-stage"
      aria-label="Rotatable 3D hand motion viewport"
      className="flex min-h-[340px] flex-col rounded-lg border border-white/8 bg-[#1A1D22]"
    >
      {/* Viewport Header */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-white/8 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="whitespace-nowrap text-sm font-semibold tracking-tight text-[#ECEEF1]">
            3D Hand View
          </h2>
          <span aria-hidden="true" className="hidden text-xs text-[#8E95A2] sm:inline">
            ·
          </span>
          <span className="hidden truncate text-xs text-[#8E95A2] sm:inline">
            Orbit &amp; zoom
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setShowCube((v) => !v)}
            title="Toggle 3x3 cube reference"
            className={`inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium transition-colors ${
              showCube
                ? 'bg-[#2A2F38] text-[#ECEEF1]'
                : 'text-[#8E95A2] hover:bg-white/6 hover:text-[#ECEEF1]'
            }`}
          >
            <Box className="h-3.5 w-3.5" />
            <span>Cube</span>
          </button>
          {hasExtractedData && (
            <button
              type="button"
              onClick={onToggleTrails}
              title="Toggle 3D fingertip motion trails (M)"
              className={`inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium transition-colors ${
                showTrails
                  ? 'bg-[#2A2F38] text-[#E89A3C]'
                  : 'text-[#C8CDD6] hover:bg-white/6 hover:text-[#ECEEF1]'
              }`}
            >
              <Spline className="h-3.5 w-3.5" />
              <span>Trails</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => triggerResetRef.current?.()}
            className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium text-[#C8CDD6] transition-colors hover:bg-white/6 hover:text-[#ECEEF1]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {/* WebGL Canvas Container */}
      <div className="relative flex-1 overflow-hidden rounded-b-lg bg-[#13161B]">
        <div ref={mountRef} className="h-full w-full" />

        {!hasExtractedData && !webglError && (
          <div className="pointer-events-none absolute inset-x-0 top-[72%] px-6 text-center">
            <p className="text-sm font-medium text-[#A2AAB8]">
              Waiting for extracted hand motion
            </p>
            <p className="mt-1 text-xs text-[#6E7684]">
              Upload a video, trim the clip, and run Extract Motion to view synced 3D hands.
            </p>
          </div>
        )}

        {hasExtractedData && activeCount === 0 && !webglError && (
          <div className="pointer-events-none absolute inset-x-0 top-4 flex justify-center px-4">
            <span className="rounded bg-[#121417]/90 px-2.5 py-1 text-xs text-[#A2AAB8]">
              {activeFrame
                ? activeFrame.decodeSkipped
                  ? 'Frame skipped during decode'
                  : 'No hands detected on this frame'
                : 'Playhead outside extracted range'}
            </span>
          </div>
        )}

        {/* Quiet bottom hand key & honest approximate placement note */}
        <div className="pointer-events-none absolute bottom-3 left-3 right-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-[#8E95A2]">
          <div className="flex items-center gap-3 rounded bg-[#121417]/88 px-2.5 py-1 font-mono">
            {(['Left', 'Right'] as const).map((role) => {
              const style = HAND_ROLE_STYLES[role];
              const h = activeFrame ? getProcessedHand(activeFrame, role) : null;
              return (
                <span key={role} className={h ? 'text-[#ECEEF1]' : 'text-[#6E7684]'}>
                  <span
                    className="mr-1.5 inline-block h-2 w-2 rounded-sm align-middle"
                    style={{
                      backgroundColor: h
                        ? h.jumpWarning
                          ? '#E06C75'
                          : style.hex
                        : '#3A414C',
                    }}
                  />
                  {style.label}
                  {h?.status === 'interpolated' ? ' (interp)' : h?.status === 'manual' ? ' (fixed)' : ''}
                </span>
              );
            })}
          </div>
          <span className="rounded bg-[#121417]/88 px-2.5 py-1 text-[#8E95A2]">
            Approximate screen-based wrist placement
          </span>
        </div>

        {webglError && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#121417]/95 p-6 text-center">
            <div className="max-w-sm">
              <AlertTriangle className="mx-auto mb-3 h-7 w-7 text-[#E89A3C]" />
              <h3 className="text-base font-semibold text-[#ECEEF1]">
                3D viewport unavailable
              </h3>
              <p className="mt-1.5 text-sm text-[#A2AAB8]">{webglError}</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
