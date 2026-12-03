import * as THREE from 'three';
import type { ActiveSportMatch } from '@core/Types';
import type { WorldState } from '@simulation/WorldState';
import type { SkyLightingState } from './WaterShader';

interface MatchVisual {
  readonly matchId: string;
  readonly group: THREE.Group;
  readonly ballGroup?: THREE.Group;
  readonly buoys: Array<{ obj: THREE.Object3D; baseX: number; baseZ: number; phase: number }>;
  readonly pennants: Array<{ obj: THREE.Object3D; baseRotY: number; phase: number }>;
  readonly ownDisposables: (THREE.BufferGeometry | THREE.Material)[];
}

/**
 * Renders live 3D woodland sports venues & props for active matches:
 * - Meadow Acorn-Ball: timber goalposts with woven nets, corner pennants, pitch chalk ring & live spinning 3D Acorn-Ball
 * - River Regatta: buoyant reed & timber course buoys with fluttering flags bobbing on the water surface
 * - Village Footrace: oval meadow pennant gates & festive wooden Start/Finish banner arch
 */
export class SportsRenderer {
  readonly rootGroup = new THREE.Group();

  private readonly visuals = new Map<string, MatchVisual>();
  private readonly sharedDisposables: (THREE.BufferGeometry | THREE.Material)[] = [];

  private readonly timberMat: THREE.MeshStandardMaterial;
  private readonly netMat: THREE.MeshStandardMaterial;
  private readonly chalkMat: THREE.MeshBasicMaterial;
  private readonly acornBodyMat: THREE.MeshPhysicalMaterial;
  private readonly acornCapMat: THREE.MeshStandardMaterial;
  private readonly reedBuoyMat: THREE.MeshStandardMaterial;
  private readonly goldFlagMat: THREE.MeshStandardMaterial;
  private readonly blueFlagMat: THREE.MeshStandardMaterial;
  private readonly whiteFlagMat: THREE.MeshStandardMaterial;

  private readonly postGeo: THREE.CylinderGeometry;
  private readonly flagGeo: THREE.BufferGeometry;
  private readonly ballBodyGeo: THREE.SphereGeometry;
  private readonly ballCapGeo: THREE.SphereGeometry;
  private readonly ballStemGeo: THREE.CylinderGeometry;
  private readonly buoyBodyGeo: THREE.CylinderGeometry;
  private readonly buoyRingGeo: THREE.TorusGeometry;

  private elapsed = 0;

  constructor(
    scene: THREE.Scene,
    private readonly world: WorldState,
  ) {
    this.rootGroup.name = 'woodland_sports';

    this.timberMat = new THREE.MeshStandardMaterial({
      color: 0x7b5231,
      roughness: 0.86,
      metalness: 0.02,
    });
    this.netMat = new THREE.MeshStandardMaterial({
      color: 0xe9e1ce,
      roughness: 0.9,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      wireframe: true,
    });
    this.chalkMat = new THREE.MeshBasicMaterial({
      color: 0xf7f1dc,
      transparent: true,
      opacity: 0.56,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.acornBodyMat = new THREE.MeshPhysicalMaterial({
      color: 0xc57d2c,
      roughness: 0.34,
      metalness: 0.05,
      clearcoat: 0.55,
      clearcoatRoughness: 0.22,
    });
    this.acornCapMat = new THREE.MeshStandardMaterial({
      color: 0x5c3a1e,
      roughness: 0.88,
    });
    this.reedBuoyMat = new THREE.MeshStandardMaterial({
      color: 0xb99a56,
      roughness: 0.82,
    });
    this.goldFlagMat = new THREE.MeshStandardMaterial({
      color: 0xebb034,
      roughness: 0.55,
      side: THREE.DoubleSide,
    });
    this.blueFlagMat = new THREE.MeshStandardMaterial({
      color: 0x3b96d4,
      roughness: 0.55,
      side: THREE.DoubleSide,
    });
    this.whiteFlagMat = new THREE.MeshStandardMaterial({
      color: 0xf4efe4,
      roughness: 0.65,
      side: THREE.DoubleSide,
    });

    this.postGeo = new THREE.CylinderGeometry(0.055, 0.068, 1.85, 8);
    const flagShape = new THREE.Shape();
    flagShape.moveTo(0, 0.24);
    flagShape.lineTo(0.62, 0.08);
    flagShape.lineTo(0, -0.14);
    flagShape.closePath();
    this.flagGeo = new THREE.ShapeGeometry(flagShape);

    this.ballBodyGeo = new THREE.SphereGeometry(0.24, 12, 10);
    this.ballCapGeo = new THREE.SphereGeometry(0.255, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.44);
    this.ballStemGeo = new THREE.CylinderGeometry(0.025, 0.032, 0.12, 6);
    this.buoyBodyGeo = new THREE.CylinderGeometry(0.22, 0.26, 0.48, 10);
    this.buoyRingGeo = new THREE.TorusGeometry(0.27, 0.055, 7, 14);
    this.buoyRingGeo.rotateX(Math.PI / 2);

    this.sharedDisposables.push(
      this.timberMat,
      this.netMat,
      this.chalkMat,
      this.acornBodyMat,
      this.acornCapMat,
      this.reedBuoyMat,
      this.goldFlagMat,
      this.blueFlagMat,
      this.whiteFlagMat,
      this.postGeo,
      this.flagGeo,
      this.ballBodyGeo,
      this.ballCapGeo,
      this.ballStemGeo,
      this.buoyBodyGeo,
      this.buoyRingGeo,
    );

    scene.add(this.rootGroup);
    this.syncMatches();
  }

  getActiveMatchCount(): number {
    return this.visuals.size;
  }

  getWarmupMaterials(): THREE.Material[] {
    return [
      this.timberMat,
      this.netMat,
      this.chalkMat,
      this.acornBodyMat,
      this.acornCapMat,
      this.reedBuoyMat,
      this.goldFlagMat,
      this.blueFlagMat,
      this.whiteFlagMat,
    ];
  }

  private syncMatches(): void {
    const activeIds = new Set<string>();
    for (const m of this.world.sports.activeMatches) {
      activeIds.add(m.id);
      if (!this.visuals.has(m.id)) {
        const vis = this.buildMatchVisual(m);
        this.visuals.set(m.id, vis);
        this.rootGroup.add(vis.group);
      }
    }
    for (const [id, vis] of this.visuals.entries()) {
      if (!activeIds.has(id)) {
        this.rootGroup.remove(vis.group);
        for (const d of vis.ownDisposables) d.dispose();
        this.visuals.delete(id);
      }
    }
  }

  private buildMatchVisual(match: ActiveSportMatch): MatchVisual {
    const group = new THREE.Group();
    group.name = `sport_venue_${match.discipline}_${match.id}`;
    const buoys: MatchVisual['buoys'] = [];
    const pennants: MatchVisual['pennants'] = [];
    const ownDisposables: (THREE.BufferGeometry | THREE.Material)[] = [];
    const terrain = this.world.terrain;

    const homeMat = new THREE.MeshStandardMaterial({
      color: match.homeColorHex,
      roughness: 0.55,
      side: THREE.DoubleSide,
    });
    const awayMat = new THREE.MeshStandardMaterial({
      color: match.awayColorHex,
      roughness: 0.55,
      side: THREE.DoubleSide,
    });
    ownDisposables.push(homeMat, awayMat);

    const cosH = Math.cos(match.heading);
    const sinH = Math.sin(match.heading);
    const toWorld = (lx: number, lz: number) => ({
      x: match.center.x + lx * cosH - lz * sinH,
      z: match.center.z + lx * sinH + lz * cosH,
    });

    let ballGroup: THREE.Group | undefined;

    if (match.discipline === 'acorn_ball') {
      // 1. Center chalk kickoff ring
      const centerRingGeo = new THREE.RingGeometry(0.95, 1.12, 24);
      centerRingGeo.rotateX(-Math.PI / 2);
      ownDisposables.push(centerRingGeo);
      const centerRing = new THREE.Mesh(centerRingGeo, this.chalkMat);
      const centerY = terrain.getRenderedSurfaceHeightAt(match.center.x, match.center.z);
      centerRing.position.set(match.center.x, centerY + 0.05, match.center.z);
      group.add(centerRing);

      // 2. Two wooden goalposts with crossbars & full 3-sided + top woven nets matching ObstacleMap bounds
      const goalHalfW = 1.45;
      const goalHeight = 1.7;
      const goalDepth = 0.8;
      const crossbarGeo = new THREE.CylinderGeometry(0.05, 0.05, goalHalfW * 2 + 0.14, 8);
      crossbarGeo.rotateX(Math.PI / 2);
      const depthBarGeo = new THREE.CylinderGeometry(0.038, 0.038, goalDepth + 0.06, 6);
      depthBarGeo.rotateZ(Math.PI / 2);
      const rearPostGeo = new THREE.CylinderGeometry(0.04, 0.048, goalHeight, 6);
      const netBackGeo = new THREE.PlaneGeometry(goalHalfW * 2, goalHeight, 6, 4);
      const netSideGeo = new THREE.PlaneGeometry(goalDepth, goalHeight, 3, 4);
      const netTopGeo = new THREE.PlaneGeometry(goalDepth, goalHalfW * 2, 3, 6);
      netTopGeo.rotateX(-Math.PI / 2);
      ownDisposables.push(
        crossbarGeo,
        depthBarGeo,
        rearPostGeo,
        netBackGeo,
        netSideGeo,
        netTopGeo,
      );

      for (const side of [-1, 1] as const) {
        const gCenter = toWorld(side * match.pitchHalfLength, 0);
        const gY = terrain.getRenderedSurfaceHeightAt(gCenter.x, gCenter.z);
        const goalGroup = new THREE.Group();
        goalGroup.position.set(gCenter.x, gY, gCenter.z);
        goalGroup.rotation.y = -match.heading + (side === 1 ? 0 : Math.PI);

        for (const zOff of [-goalHalfW, goalHalfW]) {
          const post = new THREE.Mesh(this.postGeo, this.timberMat);
          post.position.set(0, goalHeight * 0.5, zOff);
          post.castShadow = true;
          goalGroup.add(post);

          // Rear corner support stanchion & top/ground side bars framing the solid net cage
          const rearPost = new THREE.Mesh(rearPostGeo, this.timberMat);
          rearPost.position.set(goalDepth, goalHeight * 0.5, zOff);
          rearPost.castShadow = true;
          goalGroup.add(rearPost);

          const topSideBar = new THREE.Mesh(depthBarGeo, this.timberMat);
          topSideBar.position.set(goalDepth * 0.5, goalHeight, zOff);
          goalGroup.add(topSideBar);

          const botSideBar = new THREE.Mesh(depthBarGeo, this.timberMat);
          botSideBar.position.set(goalDepth * 0.5, 0.05, zOff);
          goalGroup.add(botSideBar);

          const sideNet = new THREE.Mesh(netSideGeo, this.netMat);
          sideNet.position.set(goalDepth * 0.5, goalHeight * 0.5, zOff);
          goalGroup.add(sideNet);
        }
        const bar = new THREE.Mesh(crossbarGeo, this.timberMat);
        bar.position.set(0, goalHeight, 0);
        bar.castShadow = true;
        goalGroup.add(bar);

        const rearTopBar = new THREE.Mesh(crossbarGeo, this.timberMat);
        rearTopBar.scale.set(0.75, 0.75, 1);
        rearTopBar.position.set(goalDepth, goalHeight, 0);
        goalGroup.add(rearTopBar);

        const rearBotBar = new THREE.Mesh(crossbarGeo, this.timberMat);
        rearBotBar.scale.set(0.75, 0.75, 1);
        rearBotBar.position.set(goalDepth, 0.05, 0);
        goalGroup.add(rearBotBar);

        const net = new THREE.Mesh(netBackGeo, this.netMat);
        net.rotation.y = Math.PI / 2;
        net.position.set(goalDepth, goalHeight * 0.5, 0);
        goalGroup.add(net);

        const topNet = new THREE.Mesh(netTopGeo, this.netMat);
        topNet.position.set(goalDepth * 0.5, goalHeight, 0);
        goalGroup.add(topNet);

        // Team pennant atop each goal
        const gFlag = new THREE.Mesh(this.flagGeo, side === 1 ? awayMat : homeMat);
        gFlag.position.set(0, goalHeight + 0.12, goalHalfW);
        goalGroup.add(gFlag);
        pennants.push({ obj: gFlag, baseRotY: 0, phase: side * 1.4 });

        group.add(goalGroup);
      }

      // 3. Four corner pennants framing the pitch
      let cIdx = 0;
      for (const sx of [-1, 1] as const) {
        for (const sz of [-1, 1] as const) {
          const corner = toWorld(sx * match.pitchHalfLength, sz * match.pitchHalfWidth);
          const cy = terrain.getRenderedSurfaceHeightAt(corner.x, corner.z);
          const pole = new THREE.Mesh(this.postGeo, this.timberMat);
          pole.scale.set(0.75, 0.72, 0.75);
          pole.position.set(corner.x, cy + 0.65, corner.z);
          pole.castShadow = true;
          group.add(pole);

          const flag = new THREE.Mesh(this.flagGeo, sx < 0 ? homeMat : awayMat);
          flag.scale.setScalar(0.8);
          flag.position.set(corner.x, cy + 1.18, corner.z);
          group.add(flag);
          pennants.push({ obj: flag, baseRotY: match.heading, phase: cIdx++ * 1.1 });
        }
      }

      // 4. Live 3D Acorn-Ball!
      ballGroup = new THREE.Group();
      ballGroup.name = 'acorn_ball';
      const body = new THREE.Mesh(this.ballBodyGeo, this.acornBodyMat);
      body.scale.set(1.0, 1.08, 1.0);
      body.castShadow = true;
      const cap = new THREE.Mesh(this.ballCapGeo, this.acornCapMat);
      cap.position.y = 0.02;
      const stem = new THREE.Mesh(this.ballStemGeo, this.acornCapMat);
      stem.position.y = 0.28;
      ballGroup.add(body, cap, stem);
      ballGroup.position.set(match.ballX, match.ballY, match.ballZ);
      group.add(ballGroup);
    } else if (match.discipline === 'river_regatta') {
      // Floating reed & timber buoys around the waterway course
      const waterY = this.world.getEffectiveWaterLevel();
      match.waypoints.forEach((wp, idx) => {
        const buoy = new THREE.Group();
        const body = new THREE.Mesh(this.buoyBodyGeo, this.reedBuoyMat);
        body.position.y = 0.14;
        body.castShadow = true;
        const ring = new THREE.Mesh(this.buoyRingGeo, idx === 0 ? this.whiteFlagMat : idx % 2 === 0 ? homeMat : awayMat);
        ring.position.y = 0.06;
        const mast = new THREE.Mesh(this.postGeo, this.timberMat);
        mast.scale.set(0.42, 0.52, 0.42);
        mast.position.y = 0.68;
        const flag = new THREE.Mesh(this.flagGeo, idx === 0 ? this.whiteFlagMat : idx % 2 === 0 ? homeMat : awayMat);
        flag.scale.setScalar(0.85);
        flag.position.set(0, 1.02, 0);
        buoy.add(body, ring, mast, flag);
        buoy.position.set(wp.x, waterY, wp.z);
        group.add(buoy);
        buoys.push({ obj: buoy, baseX: wp.x, baseZ: wp.z, phase: idx * 1.3 });
        pennants.push({ obj: flag, baseRotY: idx * 0.6, phase: idx * 1.3 });
      });
    } else {
      // Village Footrace: oval pennant gates + Start/Finish arch at waypoint 0
      const archBarGeo = new THREE.CylinderGeometry(0.055, 0.055, 2.7, 8);
      archBarGeo.rotateZ(Math.PI / 2);
      ownDisposables.push(archBarGeo);

      match.waypoints.forEach((wp, idx) => {
        const gy = terrain.getRenderedSurfaceHeightAt(wp.x, wp.z);
        if (idx === 0) {
          // Festive Start/Finish wooden arch
          const nextWp = match.waypoints[1] ?? match.center;
          const archYaw = Math.atan2(nextWp.x - wp.x, nextWp.z - wp.z);
          const arch = new THREE.Group();
          arch.position.set(wp.x, gy, wp.z);
          arch.rotation.y = archYaw;
          for (const sx of [-1.25, 1.25]) {
            const post = new THREE.Mesh(this.postGeo, this.timberMat);
            post.scale.set(1.0, 1.2, 1.0);
            post.position.set(sx, 1.1, 0);
            post.castShadow = true;
            arch.add(post);
          }
          const bar = new THREE.Mesh(archBarGeo, this.timberMat);
          bar.position.set(0, 2.15, 0);
          arch.add(bar);
          for (let b = -2; b <= 2; b++) {
            const banner = new THREE.Mesh(
              this.flagGeo,
              b % 2 === 0 ? homeMat : awayMat,
            );
            banner.scale.setScalar(0.55);
            banner.rotation.z = -Math.PI / 2;
            banner.position.set(b * 0.44, 2.1, 0);
            arch.add(banner);
          }
          group.add(arch);
        } else {
          const pole = new THREE.Mesh(this.postGeo, this.timberMat);
          pole.scale.set(0.8, 0.9, 0.8);
          pole.position.set(wp.x, gy + 0.82, wp.z);
          pole.castShadow = true;
          group.add(pole);

          const flag = new THREE.Mesh(this.flagGeo, idx % 2 === 0 ? homeMat : awayMat);
          flag.position.set(wp.x, gy + 1.48, wp.z);
          group.add(flag);
          pennants.push({ obj: flag, baseRotY: idx * 0.5, phase: idx * 0.9 });
        }
      });
    }

    return {
      matchId: match.id,
      group,
      ballGroup,
      buoys,
      pennants,
      ownDisposables,
    };
  }

  update(dt: number, sky?: Pick<SkyLightingState, 'windStrength'>): void {
    this.syncMatches();
    const safeDt = Math.min(0.1, Math.max(0, dt));
    this.elapsed += safeDt;
    const wind = sky ? 0.6 + sky.windStrength * 1.4 : 1.0;
    const waterY = this.world.getEffectiveWaterLevel();

    for (const match of this.world.sports.activeMatches) {
      const vis = this.visuals.get(match.id);
      if (!vis) continue;

      if (vis.ballGroup) {
        const prevX = vis.ballGroup.position.x;
        const prevZ = vis.ballGroup.position.z;
        vis.ballGroup.position.set(match.ballX, match.ballY, match.ballZ);
        const dx = match.ballX - prevX;
        const dz = match.ballZ - prevZ;
        const moved = Math.hypot(dx, dz);
        if (moved > 0.002) {
          vis.ballGroup.rotation.x += moved * 3.8;
          vis.ballGroup.rotation.z -= moved * 1.6;
        }
      }

      for (const b of vis.buoys) {
        b.obj.position.set(
          b.baseX,
          waterY + Math.sin(this.elapsed * 2.2 + b.phase) * 0.045,
          b.baseZ,
        );
        b.obj.rotation.z = Math.sin(this.elapsed * 1.8 + b.phase) * 0.08;
        b.obj.rotation.x = Math.cos(this.elapsed * 1.5 + b.phase) * 0.06;
      }

      for (const p of vis.pennants) {
        p.obj.rotation.y = p.baseRotY + Math.sin(this.elapsed * 4.5 * wind + p.phase) * 0.24;
      }
    }
  }

  dispose(): void {
    for (const vis of this.visuals.values()) {
      this.rootGroup.remove(vis.group);
      for (const d of vis.ownDisposables) d.dispose();
    }
    this.visuals.clear();
    this.rootGroup.parent?.remove(this.rootGroup);
    for (const d of this.sharedDisposables) d.dispose();
    this.sharedDisposables.length = 0;
  }
}
