import * as THREE from 'three/webgpu';
import { abs, emissive, float, Fn, floor, fract, hash, If, Loop, max, mix, mrt, output, pass, renderOutput, screenUV, select, min, pow, smoothstep, sRGBTransferOETF, step, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { bilateralBlur } from 'three/examples/jsm/tsl/display/BilateralBlurNode.js';
import { fxaa } from 'three/examples/jsm/tsl/display/FXAANode.js';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { godrays } from 'three/examples/jsm/tsl/display/GodraysNode.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { SceneLayout } from '../../terrain/generators/types';
import type { Scenario } from '../../terrain/scenarios';
import type { Terrain } from '../../terrain/Terrain';
import { CompileQueue } from '../compileQueue';
import { WarmSet } from '../warmSet';
import { keyLight, sizeOf, startPose, type GpuTimer, type Stage, type StageOptions } from '../stage';
import { Atmosphere, POST_LAYER } from './atmosphere';
import { Craters } from './craters';
import { DustMotes } from './dust';
import { Glow } from './glow';
import { HeatShimmer } from './heat';
import { ActivityLeds } from './leds';
import { HeroOverlays } from './heroOverlays';
import { LightOverlays } from './lightOverlays';
import { CarParts } from './carParts';
import { DeskParts } from './deskParts';
import { MicrowaveParts } from './microwaveParts';
import { SpeakerParts } from './speakerParts';
import { createTerrainMaterial } from './terrainMaterial';

/** Key light direction: steep from the side, so the walls cast long shafts. */
const SUN_OFFSET = new THREE.Vector3(-60, 150, 36);
/** Strength of the god rays added to the image. */
const RAYS = 0.5;
/** A layer for one thing drawn alone. */
const BIT_LAYER = 30;
/** Frames after a warm-up in which a missing pipeline is made in the background (about two seconds). */
const SOFT_FRAMES = 120;
/** Bloom strength (the same at every hue). */
const BLOOM = 0.3;
/** Uniforms a special attack's scene drives: the world dims, the edges close in, a flash, a blur towards the edges. */
export interface StageFx {
  /** Its lights go here. */
  scene: THREE.Scene;
  /** Distance to the world behind a point of the screen (a node). */
  depthAt(at: THREE.Node): THREE.Node<'float'>;
  dim: { value: number };
  vignette: { value: number };
  flash: { value: number };
  flashTint: { value: THREE.Vector3 };
  focusBlur: { value: number };
  /** A pool of warm light in a place (x, y, z, its radius); how much of what is outside it goes dark. */
  pool: { value: THREE.Vector4 };
  poolOn: { value: number };
  /** How warm it is (0..1). */
  poolWarm: { value: number };
  /** The whole picture towards black. */
  fade: { value: number };
  /** A blackout: the world goes dark and cold, its lights out (0..1), and how much of it shows in the spot. */
  black: { value: number };
  reveal: { value: number };
  /** How far away the one the picture is about is. */
  subject: { value: number };
  /** A place on the screen that does not dim: its middle (u, v down), its radius, the picture's aspect. */
  spot: { value: THREE.Vector4 };
  /** How far away it is. */
  spotAt: { value: number };
}

/** The menus' layer: their own scene over the picture, which they tint in the teams' colours. Costs nothing while hidden. */
export interface MenuLayer {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  show(on: boolean): void;
  /** Make the shaders of everything in its scene. */
  warm(): Promise<void>;
  /**
   * Make the shaders of what `shown` has in the scene when it calls `start`, in the background, the menus drawn on
   * meanwhile. `start` takes its list of what to compile before it returns: `shown` may hide it all again at once.
   */
  later(shown: (start: () => Promise<void>) => Promise<void>): Promise<void>;
  /** How much the picture is tinted (0..1), and the colours left and right. */
  amount: { value: number };
  left: { value: THREE.Color };
  right: { value: THREE.Color };
  /** Where the seam between the two colours is (-0.5..0.5 of the width; beyond: off the picture), how bright, seconds. */
  seam: { value: number };
  /** How far the colours have opened from the seam, showing the picture (0: shut; 1.4: all open). */
  open: { value: number };
  glow: { value: number };
  time: { value: number };
  /** A charge runs along the seam (0..1). */
  flare: { value: number };
}

/**
 * Hidden branches are not worth their matrices: three updates every object's world matrix each frame, seen or not
 * (a bug of the next match, a menu fighter kept for later, a pool of effects). For the frame they are taken out of
 * their parents' lists of children (the objects themselves untouched, still knowing their parent), from the top of
 * the scene down `depth` levels; `unpark` puts each back where it was, as soon as the frame is drawn.
 */
const parked: { parent: THREE.Object3D; child: THREE.Object3D; at: number }[] = [];
function park(root: THREE.Object3D, depth: number): void {
  const list = root.children;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (!c.visible) {
      parked.push({ parent: root, child: c, at: i });
      list.splice(i--, 1);
    } else if (depth > 1 && c.children.length > 0) park(c, depth - 1);
  }
}
function unpark(): void {
  // (back in the reverse order: each goes back to the index it had before those after it were taken)
  for (let k = parked.length - 1; k >= 0; k--) {
    const p = parked[k];
    p.parent.children.splice(Math.min(p.at, p.parent.children.length), 0, p.child);
  }
  parked.length = 0;
}

/** Ray-march steps of the god rays (half resolution). */
const RAY_STEPS = 16;

/**
 * The renderer (three.js WebGPURenderer + TSL), with:
 * height fog with a coloured floor layer and dark corners, half-resolution ray-marched god rays from
 * the key light's shadow map, HDR bloom from emissive parts under ACES tone mapping, the render-only
 * glass panel, dust motes moved by a compute shader, heat shimmer and blinking activity LEDs.
 *
 * Where WebGPU is missing, the same code runs on three's WebGL2 backend, without the motes (no compute)
 * and without GPU timestamps.
 */
export async function createGpuStage(canvas: HTMLCanvasElement, terrain: Terrain, options: StageOptions): Promise<Stage> {
  const hasWebGPU = 'gpu' in navigator && (await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })) !== null;
  const renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: false,
    powerPreference: 'high-performance',
    trackTimestamp: options.timestamps && hasWebGPU,
    forceWebGL: !hasWebGPU,
  });
  await renderer.init();
  const baseContext = renderer.contextNode;
  // (for a while after a map's shaders are compiled, any pipeline still missing is made in the background, and what
  // needs it shows a few frames later: the shadow passes of the parts craters cut are keyed apart from the warm-up's,
  // and made at once they held the first frame of a new map up to two seconds)
  // (and for as long as one of those background pipelines is still being built: the same soft mode holds, so a second
  // object that needs it does not make it again on the spot)
  let softFrames = 0;
  /** (`late`, dev only: what each pipeline made in a drawn frame was made for, to be looked at from the console) */
  const pipelineStats = { sync: 0, async: 0, pending: 0, late: [] as { object: THREE.Object3D; material: THREE.Material; stack: string }[] };
  const softPromises: Promise<unknown>[] = [];
  softPromises.push = (...made: Promise<unknown>[]): number => {
    for (const p of made) {
      pipelineStats.pending++;
      const settled = (): void => {
        pipelineStats.pending--;
      };
      p.then(settled, settled);
    }
    return Array.prototype.push.apply(softPromises, made);
  };
  {
    const pipelines = (renderer as unknown as { _pipelines: { updateForRender(o: unknown): void; getForRender(o: unknown, p: Promise<unknown>[] | null): unknown } })._pipelines;
    const own = pipelines.updateForRender.bind(pipelines);
    pipelines.updateForRender = (o: unknown): void => {
      if (softFrames > 0 || pipelineStats.pending > 0) pipelines.getForRender(o, softPromises);
      else own(o);
    };
  }
  // (for the debug tools: its caches of shaders and pipelines, counted in reviews)
  (globalThis as { __renderer?: unknown }).__renderer = renderer;
  // (dev only: a pipeline made in a drawn frame, which stops the frame until it is built, is logged and counted; the ones
  // made on purpose, inside `allowSync`, are not)
  let syncAllowed = 0;
  const allowSync = <T>(fn: () => T): T => {
    syncAllowed++;
    try {
      return fn();
    } finally {
      syncAllowed--;
    }
  };
  if (import.meta.env.DEV) {
    type Made = { material: THREE.Material; object: THREE.Object3D };
    const backend = renderer.backend as unknown as { createRenderPipeline(o: Made, promises: unknown[] | null): unknown };
    const made = backend.createRenderPipeline.bind(backend);
    backend.createRenderPipeline = (o, promises): unknown => {
      if (promises !== null) pipelineStats.async++;
      else if (syncAllowed === 0) {
        pipelineStats.sync++;
        if (pipelineStats.late.length < 400) pipelineStats.late.push({ object: o.object, material: o.material, stack: new Error().stack ?? '' });
        const path: string[] = [];
        for (let n: THREE.Object3D | null = o.object; n !== null && path.length < 4; n = n.parent) path.push(n.name || n.type);
        const verts = (o.object as THREE.Mesh).geometry?.getAttribute('position')?.count;
        console.warn('[warm] pipeline made in a drawn frame:', o.material.type, o.material.name, path.join(' < '), verts === undefined ? '' : `${verts} vertices`);
      }
      return made(o, promises);
    };
  }
  const isGPU = (renderer.backend as unknown as { isWebGPUBackend?: boolean }).isWebGPUBackend === true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap; // soft: filtered with `shadow.radius` below

  const scene = new THREE.Scene();
  /** What the map's warm-up compiles besides what is drawn (see `WarmSet`). */
  const warmSet = new WarmSet();
  scene.add(warmSet.root);
  const hud = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, 1, 0.5, 800);
  const center = new THREE.Vector3();
  startPose(terrain, camera.position, center);

  const pmrem = new THREE.PMREMGenerator(renderer);
  // (its own few pipelines, made here on purpose: nothing is drawn yet)
  scene.environment = allowSync(() => pmrem.fromScene(new RoomEnvironment(), 0.04).texture);
  scene.environmentIntensity = 0.4;
  scene.add(new THREE.HemisphereLight(0x9fb4d8, 0x2a221c, 0.22));
  const [sun, sunTarget] = keyLight(terrain, SUN_OFFSET);
  /** Where the key light stands, from the map centre (the scenario may set its own). */
  const sunOffset = SUN_OFFSET.clone();
  // late sun in a warm room
  sun.color.setHex(0xffb878);
  sun.intensity = 3.9;
  sun.shadow.radius = 5;
  // (its shadow map is drawn every second frame: its box is fixed to the map, so a shadow is at most one frame behind,
  // and the pass was the dearest part of a frame with many bugs)
  sun.shadow.autoUpdate = false;
  let shadowTurn = 0;
  scene.add(sun, sunTarget);

  const glow = new Glow();
  const atmosphere = new Atmosphere(glow, scene);
  const sunDir = new THREE.Vector3().copy(SUN_OFFSET).normalize();
  atmosphere.sunDir.value.copy(sunDir);
  const craters = new Craters();
  const look = createTerrainMaterial(glow, craters);
  const heat = new HeatShimmer();
  const leds = new ActivityLeds(scene, craters);
  const overlays = new LightOverlays(scene, glow, craters);
  const heroes = new HeroOverlays(scene, glow, craters);
  const speakerParts = new SpeakerParts(scene, craters);
  const microwaveParts = new MicrowaveParts(scene, craters);
  const deskParts = new DeskParts(scene, craters);
  const carParts = new CarParts(scene, craters);
  const dust = isGPU ? new DustMotes(renderer, glow, uniform(sunDir), options.seed) : null;
  if (dust) scene.add(dust.sprite);

  // ---- post: scene (MSAA, colour + emissive + depth) -> heat shimmer, god rays, bloom -> ACES.
  // Built after the first frame: the god rays read the key light's shadow map, which exists only then.
  const scenePass = pass(scene, camera, { samples: 4 });
  // the emissive target blends like the material does: otherwise every transparent surface (glass,
  // labels) overwrites the emissive under it and the glow behind it loses its bloom
  const sceneMRT = mrt({ output, emissive });
  sceneMRT.setBlendMode('emissive', new THREE.BlendMode(THREE.MaterialBlending));
  scenePass.setMRT(sceneMRT);
  const sceneColor = scenePass.getTextureNode('output');
  const sceneEmissive = scenePass.getTextureNode('emissive');
  const sceneDepth = scenePass.getTextureNode('depth');
  /** How far the scene is behind each pixel (the camera's near and far are 0.5 and 800). */
  const depthAt = (at: THREE.Node): THREE.Node<'float'> => float(0.5 * 800).div(float(800).sub(sceneDepth.sample(at as THREE.Node<'vec2'>).r.mul(800 - 0.5))) as unknown as THREE.Node<'float'>;
  // a special attack's lights are drawn on their own: the dimmed world does not touch them
  const fxScene = new THREE.Scene();
  const fxPass = pass(fxScene, camera, { samples: 4 });
  let pipeline: THREE.RenderPipeline | null = null;
  /** The same picture with the menus over it (see `buildPipeline`). */
  let menuPipeline: THREE.RenderPipeline | null = null;
  /** Both were drawn once: each one's own pipelines are made (in a warm-up's soft frames, in the background). */
  let bothDrawn = false;
  let bloomRef: ReturnType<typeof bloom> | null = null;
  const buildPipeline = (): THREE.RenderPipeline => {
    const rays = godrays(sceneDepth, camera, sun);
    rays.raymarchSteps.value = RAY_STEPS;
    rays.resolutionScale = 0.5;
    rays.density.value = 0.22;
    rays.maxDensity.value = 0.42;
    const raysBlur = bilateralBlur(rays.getTextureNode());
    const raysTex = raysBlur.getTextureNode();
    const fxColor = fxPass.getTextureNode('output');
    const bloomPass = bloom(sceneEmissive.mul(fx.dim.mul(0.9).oneMinus()).mul(fx.black.oneMinus()).add(fxColor), BLOOM, 0.22, 0.25);
    bloomRef = bloomPass;
    const base = sceneColor.sample(heat.uv(screenUV));
    // a little warm veil where the air is lit, and the shafts on top of it
    const shaft = smoothstep(0.17, 0.42, raysTex.sample(screenUV).r).mul(raysAmount);
    const p = new THREE.RenderPipeline(renderer);
    // (a special attack: a few samples towards the middle of the picture, so its edges rush by)
    const away = screenUV.sub(0.5);
    const blurred = Fn(() => {
      const sum = vec3(base.rgb).toVar();
      const amount = fx.focusBlur.mul(smoothstep(0.22, 0.7, away.length())).mul(0.055).toVar();
      If(amount.greaterThan(0.0005), () => {
        const jitter = hash(screenUV.x.mul(1913).add(screenUV.y.mul(7919))).toVar();
        Loop(12, ({ i }) => {
          const k = float(i).add(jitter).div(12);
          sum.addAssign(sceneColor.sample(heat.uv(screenUV.sub(away.mul(amount.mul(k))))).rgb);
        });
        sum.divAssign(13);
      });
      return sum;
    })();
    const world = blurred.add(sunColor.mul(shaft));
    // (what shines stays bright while the rest dims)
    // (and what is far dims most: only the fighter stands out)
    const viewZ = depthAt(screenUV);
    const far = smoothstep(fx.subject.add(3.5), fx.subject.add(13), viewZ);
    // (a pale floor dims more, so the lights on it show; what shines of its own, the fighter and its bow, does not)
    const own = smoothstep(0.004, 0.03, sceneEmissive.sample(screenUV).rgb.dot(vec3(0.33)));
    const bright = world.dot(vec3(0.3, 0.6, 0.1));
    const pale = mix(0.3, 0.86, smoothstep(0.12, 0.5, bright).mul(own.oneMinus())).add(smoothstep(0.45, 1, bright).mul(own.oneMinus()).mul(0.1));
    // (the one it aims at keeps its light: a soft spot on the screen)
    const spot = smoothstep(fx.spot.z, 0, vec2(screenUV.x.sub(fx.spot.x).mul(fx.spot.w), screenUV.y.sub(fx.spot.y)).length()).mul(smoothstep(6, 1.5, abs(viewZ.sub(fx.spotAt))));
    const dimBy = spot.mul(0.8).oneMinus().mul(min(fx.dim.mul(mix(pale, 1.12, far)), 0.988));
    // (a pool of light: where in the world this pixel is)
    const ray = eye.forward.add(eye.right.mul(screenUV.x.mul(2).sub(1))).add(eye.up.mul(float(1).sub(screenUV.y.mul(2))));
    const there = eye.at.add(ray.mul(viewZ));
    const outside = smoothstep(fx.pool.w.mul(0.5), fx.pool.w.mul(1.35), there.sub(fx.pool.xyz).length()).mul(fx.poolOn);
    const warm = mix(vec3(1), vec3(0.98, 0.72, 0.42).mul(smoothstep(0.25, 0.75, bright).mul(0.3).oneMinus()), fx.poolOn.mul(fx.poolWarm).mul(own.oneMinus()));
    const lit = world.mul(dimBy.oneMinus()).mul(warm).mul(outside.mul(own.mul(0.6).oneMinus()).mul(0.93).oneMinus());
    // (a blackout: what is left is moonlight)
    const lum = world.dot(vec3(0.3, 0.6, 0.1)).mul(own.mul(0.85).oneMinus());
    const night = vec3(0.42, 0.58, 1).mul(pow(max(lum, 0), 0.7).div(lum.mul(2).add(1))).mul(0.15);
    const dimmed = mix(lit, night.add(world.mul(spot).mul(fx.reveal)), fx.black);
    const edge = smoothstep(0.35, 0.85, away.length());
    const final = dimmed.mul(edge.mul(fx.vignette).oneMinus()).add(fxColor.sample(screenUV).rgb).add(bloomPass.rgb.mul(fx.dim.mul(0.25).add(1))).add(vec3(fx.flashTint).mul(fx.flash).mul(smoothstep(0.34, 0.0, away.length())).mul(1.5)).mul(fx.fade.oneMinus());
    // debug views: 1 = god rays only, 2 = bloom only, 3 = emissive buffer
    const raysView = mix(base.rgb.mul(0.15), sunColor, raysTex.sample(screenUV).r);
    const viewN = select(debugView.lessThan(2.5), bloomPass.rgb, sceneEmissive.sample(screenUV).rgb);
    // tone map here, then FXAA on the display image (edges and thin highlights stop crawling)
    p.outputColorTransform = false;
    const shown = fxaa(renderOutput(vec4(select(debugView.lessThan(0.5), final, select(debugView.lessThan(1.5), raysView, viewN)), 1)));
    // labels last: over the display image, untouched by heat shimmer, bloom and FXAA (no crawl)
    hudPass = pass(hud, camera);
    const hudColor = hudPass.getTextureNode('output');
    const hudAlpha = hudColor.a;
    plain = vec4(mix((shown as unknown as THREE.Node<'vec4'>).rgb, sRGBTransferOETF(hudColor.rgb.div(max(hudAlpha, 0.001))) as THREE.Node<'vec3'>, hudAlpha), 1) as THREE.Node<'vec4'>;
    p.outputNode = plain;
    // (the same picture under the menus: a pipeline of its own over the same passes, so a menu that comes or goes only
    // picks which of the two is drawn; one pipeline with its output changed was built again each time, seven pipelines
    // in a drawn frame)
    const m = new THREE.RenderPipeline(renderer);
    m.outputColorTransform = false;
    m.outputNode = withMenu(plain);
    menuPipeline = m;
    return p;
  };
  /** The pipeline, once the key light has its shadow map: one small lit thing is drawn for that, alone (the map itself would be compiled twice). */
  const firstPipeline = (): THREE.RenderPipeline => {
    const bit = new THREE.Mesh(new THREE.PlaneGeometry(0.01, 0.01), new THREE.MeshStandardNodeMaterial());
    bit.layers.set(BIT_LAYER);
    bit.receiveShadow = true;
    // (it casts too, and the key light's shadow pass is drawn once, with it alone: that makes the shadow map and the
    // shadow pass's material, which the warm-up needs to compile the map's shadows; else the first warm-up skips them)
    bit.castShadow = true;
    bit.frustumCulled = false;
    scene.add(bit);
    const view = camera.clone();
    view.layers.set(BIT_LAYER);
    sun.shadow.needsUpdate = true;
    // (the key light is on the bit's layer for this one draw, else it is not in the bit's lights and no shadow pass runs)
    sun.layers.enable(BIT_LAYER);
    allowSync(() => renderer.render(scene, view));
    sun.layers.disable(BIT_LAYER);
    scene.remove(bit);
    pipeline = buildPipeline();
    camera.layers.enable(POST_LAYER);
    return pipeline;
  };
  const raysAmount = uniform(RAYS);
  // ---- the menus' layer: a pass of its own, in the picture only while a menu is up
  let menuOn = false;
  /** The menus alone, over the dark: drawn while the world's shaders are compiled. */
  let menuOnly: THREE.RenderPipeline | null = null;
  let menuOnlyMade = false;
  /**
   * The shadows' pass's own material: three sets it on the scene while it draws the shadows, and keys its pipelines by
   * it (a material like it compiles the same shader but not the same pipelines); so it is taken as three sets it.
   */
  /** The names' pass, over the picture (compiled with the map: the names are hidden while a menu is up). */
  let hudPass: ReturnType<typeof pass> | null = null;
  let shadowPass: THREE.Material | null = null;
  {
    let over: THREE.Material | null = scene.overrideMaterial;
    Object.defineProperty(scene, 'overrideMaterial', {
      configurable: true,
      get: () => over,
      set: (m: THREE.Material | null) => {
        if (m && (m as unknown as { isShadowPassMaterial?: boolean }).isShadowPassMaterial) shadowPass = m;
        over = m;
      },
    });
  }
  let plain: THREE.Node<'vec4'> | null = null;
  const menuScene = new THREE.Scene();
  menuScene.environment = scene.environment;
  menuScene.environmentIntensity = 0.55;
  const menuCamera = new THREE.PerspectiveCamera(28, 1, 0.5, 60);
  const menu = { amount: uniform(0), left: uniform(new THREE.Color(0xff6b5e)), right: uniform(new THREE.Color(0x5fb0ff)), seam: uniform(0), glow: uniform(0), time: uniform(0), open: uniform(1.4), flare: uniform(0), aspect: uniform(1.8) };
  const menuPass = pass(menuScene, menuCamera, { samples: 4 });
  const withMenu = (under: THREE.Node<'vec4'>): THREE.Node<'vec4'> => {
    const aspect = menu.aspect;
    const y = screenUV.y;
    const d0 = screenUV.x.sub(0.5).sub(menu.seam).add(y.sub(0.5).mul(0.1));
    // a jagged arc: it jumps to a new shape many times a second
    const jag = (cells: number, rate: number, amount: number, seed: number): THREE.Node<'float'> => {
      const k = y.mul(cells);
      const beat = floor(menu.time.mul(rate)).mul(17).add(seed);
      const at = (i: THREE.Node<'float'>): THREE.Node<'float'> => hash(floor(i).add(beat).add(1000)).sub(0.5) as unknown as THREE.Node<'float'>;
      return mix(at(k as unknown as THREE.Node<'float'>), at(k.add(1) as unknown as THREE.Node<'float'>), fract(k)).mul(amount) as unknown as THREE.Node<'float'>;
    };
    const d = d0.add(jag(13, 11, 0.012, 0)).add(jag(41, 17, 0.005, 400));
    const branch = d0.add(jag(9, 9, 0.05, 900)).add(jag(33, 14, 0.012, 1300));
    const color = mix(menu.left, menu.right, smoothstep(-0.001, 0.001, d)) as unknown as THREE.Node<'vec3'>;
    // (the map keeps its own light and much of its own colour; shadows take the team's, the bottom is darkest)
    const grey = under.rgb.dot(vec3(0.3, 0.6, 0.1));
    const low = smoothstep(0.3, 0.95, y);
    const lift = under.rgb.mul(1.12).add(0.015);
    const split = mix(lift, color.mul(grey.mul(1.15).add(0.035)), mix(float(0.5), float(0.26), smoothstep(0.1, 0.8, grey)));
    const corner = smoothstep(0.45, 0.95, screenUV.sub(vec2(0.5, 0.42)).length());
    const tinted = split.mul(mix(float(0.92), float(0.4), low)).mul(corner.mul(0.55).oneMinus());
    // while it is shut: the team's colour, slanted bars running over it
    const bars = step(0.5, fract(screenUV.x.mul(aspect).add(y.mul(0.35)).mul(9).sub(menu.time.mul(0.9).mul(select(d.greaterThan(0), float(1), float(-1))))));
    const shut = color.mul(mix(float(0.2), float(0.27), bars));
    const rip = abs(d).sub(menu.open.add(jag(23, 5, 0.03, 70)));
    const under2 = mix(under.rgb, tinted, menu.amount);
    const covered = step(0, rip);
    const px = abs(d).mul(aspect).mul(1080);
    const bpx = abs(branch).mul(aspect).mul(1080);
    const pulse = y.mul(9).sub(menu.time.mul(5)).sin().mul(0.5).add(0.5).pow(3).mul(0.9).add(0.8).add(menu.flare.mul(1.6));
    const below = smoothstep(0.17, 0.24, y);
    const core = smoothstep(3.4, 1.4, px).mul(1.5);
    const halo = px.mul(0.06).negate().exp().mul(0.75).add(px.mul(0.012).negate().exp().mul(0.16));
    const thin = smoothstep(2.2, 0.6, bpx).mul(0.8).add(bpx.mul(0.12).negate().exp().mul(0.3)).mul(menu.flare.mul(1.6).add(0.12)).mul(y.mul(21).sub(menu.time.mul(3)).sin().mul(y.mul(8).add(menu.time.mul(1.3)).sin()).sub(0.15).max(0)).mul(1.6);
    const arc = vec3(1, 0.97, 0.88).mul(core).add(vec3(1, 0.58, 0.16).mul(halo)).add(vec3(1, 0.75, 0.4).mul(thin)).mul(pulse).mul(menu.glow).mul(below);
    const edge = vec3(1, 0.8, 0.45).mul(abs(rip).mul(90).negate().exp().mul(1.4)).mul(smoothstep(1.2, 0.8, menu.open)).mul(menu.glow.min(1));
    const back = mix(under2, shut, covered).add(arc.mul(covered.max(menu.amount))).add(edge);
    const front = menuPass.getTextureNode('output');
    const a = front.a.min(1);
    const drawn = renderOutput(vec4(front.rgb.div(max(a, 0.001)), 1)) as unknown as THREE.Node<'vec4'>;
    return vec4(mix(back, drawn.rgb, a), 1) as THREE.Node<'vec4'>;
  };
  const fx = { scene: fxScene, depthAt, dim: uniform(0), vignette: uniform(0), flash: uniform(0), flashTint: uniform(new THREE.Vector3(0.25, 0.8, 1)), focusBlur: uniform(0), pool: uniform(new THREE.Vector4(0, 0, 0, 1)), poolOn: uniform(0), poolWarm: uniform(1), fade: uniform(0), black: uniform(0), reveal: uniform(0), subject: uniform(10), spot: uniform(new THREE.Vector4(0, 0, 0.0001, 1)), spotAt: uniform(10) };
  const eye = { at: uniform(new THREE.Vector3()), forward: uniform(new THREE.Vector3()), right: uniform(new THREE.Vector3()), up: uniform(new THREE.Vector3()) };
  /** Where the picture is taken from (for the pool). */
  const aimEye = (): void => {
    const t = Math.tan((camera.fov * Math.PI) / 360);
    const e = camera.matrixWorld.elements;
    eye.at.value.set(e[12], e[13], e[14]);
    eye.right.value.set(e[0], e[1], e[2]).multiplyScalar(t * camera.aspect);
    eye.up.value.set(e[4], e[5], e[6]).multiplyScalar(t);
    eye.forward.value.set(-e[8], -e[9], -e[10]);
  };
  const debugView = uniform(0);
  /** The shafts in the dust are warmer than the light itself (scattering in warm, dusty air). */
  const sunColor = uniform(new THREE.Color(0xffb36b));

  const controls = new OrbitControls(camera, canvas);
  controls.target.copy(center);
  controls.enableDamping = true;
  controls.maxDistance = 300;
  controls.update();

  const resize = (): void => {
    const [w, h, ratio] = sizeOf(options);
    renderer.setPixelRatio(ratio);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    menuCamera.aspect = w / h;
    menu.aspect.value = w / h;
    menuCamera.updateProjectionMatrix();
    if (dust) dust.pixelAngle.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / (h * ratio);
  };
  resize();

  const tracking = (renderer.backend as unknown as { trackTimestamp?: boolean }).trackTimestamp === true;
  const timer: GpuTimer | null = tracking ? createTimer(renderer) : null;

  /** Compiling one thing at a time (three's compileAsync keeps its state while it waits, so two at once break it), and the world's holds. */
  const jobs = new CompileQueue();

  /**
   * The menus alone over the dark (drawn while the world is held). The pass being compiled holds the renderer's target
   * while it waits, so they are drawn round it. Its first pipelines are made here, on purpose: the world is not drawn.
   */
  const drawMenuOnly = (): void => {
    const target = renderer.getRenderTarget();
    const mrt = renderer.getMRT();
    const context = renderer.contextNode;
    renderer.setRenderTarget(null);
    renderer.setMRT(null);
    renderer.contextNode = baseContext;
    menuOnly ??= ((): THREE.RenderPipeline => {
      const p = new THREE.RenderPipeline(renderer);
      p.outputNode = withMenu(vec4(0, 0, 0, 1));
      return p;
    })();
    const only = menuOnly;
    if (menuOnlyMade) only.render();
    else {
      allowSync(() => only.render());
      menuOnlyMade = true;
    }
    renderer.setRenderTarget(target);
    renderer.setMRT(mrt);
    renderer.contextNode = context;
  };

  /** A map's shaders, side by side on the GPU's own threads (the world is held by the caller). */
  const warmJob = async (): Promise<void> => {
    if (!pipeline) firstPipeline();
    try {
      warmSet.show(scene);
      await scenePass.compileAsync(renderer);
      // (and what is drawn over the picture, hidden or not: a match's first frame made its pipeline)
      if (hudPass) {
        const shown = hud.visible;
        hud.visible = true;
        try {
          await hudPass.compileAsync(renderer);
        } finally {
          hud.visible = shown;
        }
      }
      // (and the shadows' passes, which the scene's pass does not compile: else the first frame builds every caster's
      // shadow shader at once, on this thread, a second or two; the state is put back after it, as it leaves its own)
      const lights: THREE.DirectionalLight[] = [];
      scene.traverse((o) => {
        const l = o as THREE.DirectionalLight;
        if (l.isLight && l.castShadow && l.shadow?.map && shadowPass) lights.push(l);
      });
      for (const l of lights) {
        const target = renderer.getRenderTarget();
        const mrt = renderer.getMRT();
        const over = scene.overrideMaterial;
        const mask = l.shadow.camera.layers.mask;
        if ((mask & 0xfffffffe) === 0) l.shadow.camera.layers.mask = camera.layers.mask;
        // (the shadow's material stays on the scene till it is all compiled: three may go through the objects only after
        // a wait of its own, and each one's shadow takes its own nodes from it then; the world is not drawn meanwhile)
        // (its camera as the next shadow pass will have it: its frame is only brought up to date as it draws)
        l.updateMatrixWorld(true);
        l.target.updateMatrixWorld(true);
        l.shadow.updateMatrices(l);
        scene.overrideMaterial = shadowPass;
        renderer.setRenderTarget(l.shadow.map as THREE.RenderTarget);
        renderer.setMRT(null);
        try {
          await renderer.compileAsync(scene, l.shadow.camera);
        } finally {
          scene.overrideMaterial = over;
          renderer.setRenderTarget(target);
          renderer.setMRT(mrt);
          l.shadow.camera.layers.mask = mask;
        }
      }
    } finally {
      // (the samples are hidden again before the hold is lowered: no drawn frame has them)
      warmSet.restore();
      softFrames = SOFT_FRAMES;
    }
  };

  /** How many times a map was set: a job queued for one map knows when it is for an old one. */
  let epoch = 0;
  /**
   * Compile what is not in the world yet (a material made later, a mesh still to come) against the world's own scene, in
   * the background, so what draws it later finds its pipelines made. The objects are never in the world scene.
   * Resolves `false` when it did not run (nothing to key against yet, or `stale` said so).
   */
  const prepare = (objects: readonly THREE.Object3D[], stale?: () => boolean): Promise<boolean> =>
    jobs
      .run(
        'background',
        async () => {
          if (!pipeline) throw new Error('prepare: no pipeline yet');
          const g = new THREE.Group();
          for (const o of objects) {
            o.traverse((c) => (c.frustumCulled = false));
            g.add(o);
          }
          const target = renderer.getRenderTarget();
          const mrt = renderer.getMRT();
          const context = renderer.contextNode;
          // (as the scene pass is drawn: its target and outputs; three keeps a pipeline by them)
          if (import.meta.env.DEV && (scenePass as unknown as { contextNode: unknown }).contextNode !== null) console.warn('[warm] the scene pass has a context node: prepare must set it too');
          renderer.setRenderTarget(scenePass.renderTarget);
          renderer.setMRT((scenePass as unknown as { getMRT(): THREE.MRTNode | null }).getMRT());
          try {
            await renderer.compileAsync(g, camera, scene);
            // (and the shadows of their see-through parts, a bee's wing: three draws such a shadow with the part's own
            // colour nodes and blending, pipelines no other caster has. It hands them to the shadows' material as it lists
            // a part and takes them back before it compiles, so here each such material has a copy of the shadows'
            // material that keeps them, on a scene of its own: the world is drawn on meanwhile)
            if (shadowPass) {
              const lights: THREE.DirectionalLight[] = [];
              scene.traverse((o) => {
                const l = o as THREE.DirectionalLight;
                if (l.isLight && l.castShadow && l.shadow?.map) lights.push(l);
              });
              const clear = new Map<THREE.Material, THREE.Mesh[]>();
              const drawn: THREE.Object3D[] = [];
              g.traverse((o) => {
                const m = o as THREE.Mesh;
                if (!o.visible || (!m.isMesh && !(o as THREE.Line).isLine && !(o as THREE.Points).isPoints && !(o as THREE.Sprite).isSprite)) return;
                drawn.push(o);
                const mat = m.material as THREE.Material;
                if (!m.isMesh || !m.castShadow || Array.isArray(mat) || !mat.transparent) return;
                const list = clear.get(mat);
                if (list) list.push(m);
                else clear.set(mat, [m]);
              });
              const shadowNodes = renderer as unknown as { _getShadowNodes(m: THREE.Material): Pick<THREE.NodeMaterial, 'colorNode' | 'depthNode' | 'positionNode'> };
              for (const o of drawn) o.visible = false;
              try {
                for (const [mat, meshes] of clear) {
                  const nodes = shadowNodes._getShadowNodes(mat);
                  const material = shadowPass.clone() as THREE.NodeMaterial;
                  (material as unknown as { isShadowPassMaterial: boolean }).isShadowPassMaterial = true;
                  material.transparent = true;
                  if (nodes.colorNode) material.colorNode = nodes.colorNode;
                  if (nodes.depthNode) material.depthNode = nodes.depthNode;
                  if (nodes.positionNode) material.positionNode = nodes.positionNode;
                  const cast = new THREE.Scene();
                  cast.overrideMaterial = material;
                  cast.add(g);
                  for (const m of meshes) m.visible = true;
                  for (const l of lights) {
                    const mask = l.shadow.camera.layers.mask;
                    if ((mask & 0xfffffffe) === 0) l.shadow.camera.layers.mask = camera.layers.mask;
                    renderer.setRenderTarget(l.shadow.map as THREE.RenderTarget);
                    renderer.setMRT(null);
                    // (three lists what to compile before its first wait: the light's mask is its own again by then)
                    const done = renderer.compileAsync(cast, l.shadow.camera, scene);
                    l.shadow.camera.layers.mask = mask;
                    await done;
                  }
                  for (const m of meshes) m.visible = false;
                  cast.remove(g);
                }
              } finally {
                for (const o of drawn) o.visible = true;
              }
            }
          } finally {
            renderer.setRenderTarget(target);
            renderer.setMRT(mrt);
            renderer.contextNode = context;
            g.clear();
          }
        },
        { stale },
      )
      .catch((e) => {
        if (import.meta.env.DEV) console.error('[warm] prepare failed', e);
        return false;
      });

  /**
   * A new map's look, in steps (the menu's map change runs one a frame: the parts' builders alone are 100 ms or more).
   * Run them in order; `setScenario` runs them all at once.
   */
  const scenarioSteps = (sc: Scenario, layout: SceneLayout): (() => void)[] => [
    () => {
      epoch++;
      document.body.style.background = sc.sky.css;
      // (the map may have another size now)
      sun.target.position.set(terrain.W / 2, 0, terrain.D / 2);
      sunOffset.copy(SUN_OFFSET);
      if (sc.sun) sunOffset.set(...sc.sun);
      sun.color.setHex(sc.sunColor ?? 0xffb878);
      sun.intensity = sc.sunIntensity ?? 3.9;
      scene.environmentIntensity = sc.environment ?? 0.4;
      raysAmount.value = sc.rays ?? RAYS;
      look.insideCore.value.setRGB(...(sc.inside?.core ?? [0.17, 0.15, 0.125]));
      look.insideLine.value.setRGB(...(sc.inside?.line ?? [0.3, 0.28, 0.25]));
      sun.position.copy(sun.target.position).add(sunOffset);
      sunDir.copy(sunOffset).normalize();
      atmosphere.clear.value = sc.sky.fogClear ?? 40;
      atmosphere.span.value = sc.sky.fogSpan ?? 110;
      atmosphere.cornerDark.value = sc.sky.cornerDark ?? 0.75;
      if (sc.sky.backdrop !== undefined) atmosphere.backdropColor.value.setHex(sc.sky.backdrop);
      else atmosphere.backdropColor.value.setHex(0x1a1d24).multiplyScalar(0.55);
      atmosphere.sunDir.value.copy(sunDir);
      glow.setLayout(layout);
      atmosphere.setLayout(layout, sc.sky.fog);
      heat.setLayout(layout);
      leds.setLayout(layout);
      craters.clear();
      overlays.setLayout(layout);
    },
    ...heroes.setLayoutSteps(layout),
    () => speakerParts.setLayout(layout),
    () => microwaveParts.setLayout(layout),
    () => deskParts.setLayout(layout),
    ...carParts.setLayoutSteps(layout),
    () => {
      dust?.setLayout(layout, layout.floorY);
      // the top of the scene: the glass, or (an open scene) the top of the inner box
      const top = layout.glassY > 0 ? layout.glassY : layout.inner[4];
      dust?.setTop(top);
      fitShadow(sun, layout, top);
    },
  ];

  return {
    backend: isGPU ? 'WebGPU' : 'WebGL2 (no WebGPU)',
    scene,
    hud,
    camera,
    controls,
    look: {
      material: look.material,
      setSharp: (on) => (look.sharp.value = on ? 1 : 0),
      insideCore: look.insideCore,
      insideLine: look.insideLine,
    },
    gpuTimer: timer,
    pipelines: pipelineStats,
    warmup: warmSet,
    prepare,
    soften: (frames: number): void => {
      softFrames = Math.max(softFrames, frames);
    },
    epoch: () => epoch,
    resize,
    setScale: (scale: number): void => {
      if (options.scale === scale) return;
      options.scale = scale;
      resize();
    },
    // (the turntable keeps its own craters, in its own frame: they turn with it)
    craters: {
      add(x: number, y: number, z: number, radius: number, rough = false) {
        craters.add(x, y, z, radius, rough);
        microwaveParts.addCrater(x, y, z, radius);
      },
      addTunnel(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, radius: number) {
        craters.addTunnel(x1, y1, z1, x2, y2, z2, radius);
        const dx = x2 - x1;
        const dy = y2 - y1;
        const dz = z2 - z1;
        const steps = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy + dz * dz) / (radius * 0.7)));
        for (let i = 0; i <= steps; i++) microwaveParts.addCrater(x1 + (dx * i) / steps, y1 + (dy * i) / steps, z1 + (dz * i) / steps, radius);
      },
    },
    setTurntable: (turns: number) => microwaveParts.setTurns(turns),
    setScenario(sc: Scenario, layout: SceneLayout) {
      for (const step of scenarioSteps(sc, layout)) step();
    },
    setScenarioSteps: scenarioSteps,
    hold: () => jobs.hold(),
    // (the world is held from this call, not from the job: a frame drawn before the job starts would make every pipeline
    // of the new map on the spot; the hold is lowered after the job, whatever came of it)
    warm: () => {
      const release = jobs.hold();
      return jobs
        .run('urgent', warmJob, { coalesce: 'warm' })
        .then(() => undefined)
        .finally(release);
    },
    render(seconds: number, dt: number) {
      if (jobs.holds > 0) {
        // (the world's shaders are being compiled: the world is not drawn, but the menus go on over the dark; the pass
        // being compiled holds the renderer's target while it waits, so the menus are drawn round it)
        if (!menuOn) return;
        drawMenuOnly();
        return;
      }
      glow.update(seconds);
      heat.update(camera, seconds);
      leds.update(seconds);
      heroes.update(seconds);
      carParts.update(seconds);
      dust?.update(dt);
      aimEye();
      // (every frame while a new map's pipelines come in)
      sun.shadow.needsUpdate = (shadowTurn++ & 1) === 0 || softFrames > 0;
      if (softFrames > 0) softFrames--;
      if (softFrames > 0 || pipelineStats.pending > 0) softPromises.length = 0;
      // (hidden branches are set aside for the frame: three would still update every matrix in them)
      park(scene, 3);
      park(menuScene, 3);
      // (a compile that waits, `prepare`'s, leaves the renderer set for the scene pass: the frame is drawn to the canvas)
      const target = renderer.getRenderTarget();
      const mrt = renderer.getMRT();
      const context = renderer.contextNode;
      renderer.setRenderTarget(null);
      renderer.setMRT(null);
      renderer.contextNode = baseContext;
      try {
        const world = pipeline ?? firstPipeline();
        const shown = menuOn && menuPipeline ? menuPipeline : world;
        // (the one not shown is drawn once too, under the other, while a warm-up's missing pipelines are still made in
        // the background: the passes they share make their materials as each is set up, the last time here)
        if (!bothDrawn && softFrames > 0 && menuPipeline) {
          bothDrawn = true;
          (shown === world ? menuPipeline : world).render();
        }
        shown.render();
      } finally {
        renderer.setRenderTarget(target);
        renderer.setMRT(mrt);
        renderer.contextNode = context;
        unpark();
      }
    },
    menu: {
      scene: menuScene,
      camera: menuCamera,
      ...menu,
      // (and the menus-only pipeline is made now, behind the loading sign: its first frame in a map change was 270-660 ms)
      warm: () =>
        jobs
          .run('urgent', async () => {
            await menuPass.compileAsync(renderer);
            drawMenuOnly();
          })
          .then(() => undefined),
      later: (shown) =>
        jobs
          .run('background', () => shown(() => menuPass.compileAsync(renderer)))
          .then(() => undefined)
          .catch((e) => {
            if (import.meta.env.DEV) console.error('[warm] the later warm-up of the menus failed', e);
          }),
      show(on: boolean) {
        if (on === menuOn) return;
        menuOn = on;
      },
    },
    fx,
    frameNumber: () => renderer.info.frame,
    tune: {
      rays: raysAmount,
      view: debugView,
      sharp: look.sharp,
      hueLock: { get value() { return glow.lock; }, set value(v: number) { glow.lock = v; } },
      fogClear: atmosphere.clear,
      fogSpan: atmosphere.span,
      layerTop: atmosphere.layerTop,
      layerStrength: atmosphere.layerStrength,
      cornerDark: atmosphere.cornerDark,
      exposure: { get value() { return renderer.toneMappingExposure; }, set value(v: number) { renderer.toneMappingExposure = v; } },
      sun: { get value() { return sun.intensity; }, set value(v: number) { sun.intensity = v; } },
      env: { get value() { return scene.environmentIntensity; }, set value(v: number) { scene.environmentIntensity = v; } },
      bloomStrength: { get value() { return bloomRef?.strength.value ?? 0; }, set value(v: number) { if (bloomRef) bloomRef.strength.value = v; } },
      glassVisible: { get value() { return atmosphere.glass?.visible ?? false; }, set value(v: boolean) { if (atmosphere.glass) atmosphere.glass.visible = v; } },
    },
  };
}

/**
 * Fit the key light's shadow box tightly around the enclosure: sharper shadows, and the god rays (which
 * march only inside the shadow box) stay inside the case instead of veiling the whole view.
 */
function fitShadow(sun: THREE.DirectionalLight, layout: SceneLayout, topY: number): void {
  const [x0, , z0, x1, y1, z1] = layout.inner;
  const cam = sun.shadow.camera;
  sun.updateMatrixWorld();
  sun.target.updateMatrixWorld();
  cam.position.setFromMatrixPosition(sun.matrixWorld);
  cam.lookAt(sun.target.position);
  cam.updateMatrixWorld();
  const inv = cam.matrixWorldInverse;
  const p = new THREE.Vector3();
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let c = 0; c < 8; c++) {
    p.set(c & 1 ? x1 : x0, c & 2 ? Math.max(y1 + 2, topY + 2) : 0, c & 4 ? z1 : z0).applyMatrix4(inv);
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
    minZ = Math.min(minZ, -p.z);
    maxZ = Math.max(maxZ, -p.z);
  }
  cam.left = minX - 2;
  cam.right = maxX + 2;
  cam.bottom = minY - 2;
  cam.top = maxY + 2;
  cam.near = Math.max(0.5, minZ - 4);
  cam.far = maxZ + 4;
  cam.updateProjectionMatrix();
}

/**
 * GPU time per frame from three's timestamp queries: after each resolve, the per-pass durations of the
 * frames that were resolved are summed per frame (render and compute passes).
 */
function createTimer(renderer: THREE.WebGPURenderer): GpuTimer {
  const pools = (renderer.backend as unknown as { timestampQueryPool: Record<string, { timestamps: Map<string, number> } | undefined> })
    .timestampQueryPool;
  const sums = new Map<number, number>();
  let busy = false;
  return {
    poll(onFrame) {
      if (busy) return;
      busy = true;
      Promise.all([renderer.resolveTimestampsAsync('render'), renderer.resolveTimestampsAsync('compute')])
        .then(() => {
          sums.clear();
          for (const type of ['render', 'compute']) {
            const pool = pools[type];
            if (!pool) continue;
            for (const [uid, ms] of pool.timestamps) {
              const m = /:f(\d+)$/.exec(uid);
              if (!m) continue;
              const f = Number(m[1]);
              sums.set(f, (sums.get(f) ?? 0) + ms);
            }
          }
          for (const [f, ms] of sums) onFrame(f, ms);
        })
        .finally(() => {
          busy = false;
        });
    },
  };
}
