import { _decorator, Camera, Color, Component, director, EffectAsset, gfx, Layers, macro, Mat4, Material, Mesh, MeshRenderer, Node, rendering, RenderTexture, renderer, utils, Vec3, Vec4 } from 'cc';
import { Bus } from './Bus';
const { ccclass } = _decorator;

/** Layer riêng của xe đang nằm trong ảnh chụp (user layer 19). WCam không vẽ layer này, chỉ camera chụp vẽ. */
export const BAKED_BUS_LAYER = 1 << 19;

/**
 * Chụp các xe đang đứng yên trong bãi thành 1 ảnh, WCam chỉ vẽ 1 tấm phẳng thay cho vài trăm xe 3D
 * (~370k tam giác / ~1500 model mỗi frame).
 * - Camera chụp trùng WCam (camera trực giao) -> ảnh khớp từng pixel với xe thật.
 * - Ảnh dán lên các khối hộp bao từng xe (đúng độ sâu của xe) + 1 tấm phẳng sát mặt bãi cho phần còn lại (bóng, gương...):
 *   xe 3D đang chạy / đâm vào xe khác bị nóc xe phía trước che đúng như khi tất cả đều là xe 3D.
 * - Xe bị bấm / bị va -> makeLive: về layer cũ thành xe 3D, chụp lại ảnh (không còn xe đó).
 * - WCam đổi (xoay máy, đổi tỉ lệ màn hình, chỉnh camera) -> tự chụp lại.
 * Chỉ chụp ở frame cần (bật camera chụp 1 frame rồi tắt), các frame khác không tốn gì.
 * Khử răng cưa giống hệt màn hình: màn hình WebGL2 dùng MSAA 4x (canvas antialias) nhưng builtin pipeline không bật MSAA
 * cho camera vẽ vào RenderTexture -> chen vào pipeline 1 pass MSAA 4x riêng cho camera chụp rồi resolve vào ảnh (cùng kiểu
 * khử răng cưa với màn hình, viền khớp từng pixel). Ảnh có nền (0,0,0,0) nên viền nửa trong suốt trộn đúng với nền.
 * Không chen được (WebGL1 / không dùng custom pipeline) -> chụp gấp superSample lần, shader gộp 2x2 điểm ảnh.
 * Ảnh chụp bằng cỡ màn hình (mẫu MSAA chỉ tồn tại trong pass, resolve xong là bỏ).
 */
@ccclass('BusImpostor')
export class BusImpostor extends Component {
    private wCam: Camera = null;
    private container: Node = null;
    private bakeCam: Camera = null;
    private rt: RenderTexture = null;
    private mat: Material = null;
    private quad: MeshRenderer = null;
    /** tấm phẳng phủ bãi, local của container: x0, y0, x1, y1, z */
    private ground: number[] = null;
    private baked = new Set<Bus>();
    private layers = new Map<Node, number>();
    private dirty = false;
    private camOn = false;
    private sig = '';
    /** khoảng hạ tấm ảnh dưới đáy xe thấp nhất (local của node chứa xe) */
    lift = 0.01;
    /** chụp gấp mấy lần độ phân giải màn hình (2 = 4 mẫu / pixel, viền mịn như MSAA 4x của màn hình; 1 = răng cưa, đỡ bộ nhớ) */
    superSample = 2;
    /** cạnh tối đa của ảnh chụp (giới hạn texture của GPU điện thoại) */
    maxSize = 4096;
    /** số mẫu MSAA của pass chụp (màn hình WebGL2 thường 4) */
    msaaSamples = 4;
    private rect = new Vec4(0, 0, 1, 1);
    private msaaOn = false;
    private unhook: () => void = null;
    private static tmpM = new Mat4();
    private static tmpP = new Vec3();

    setup(wCam: Camera, container: Node, effect: EffectAsset, buses: Bus[]) {
        if(!wCam || !container || !effect) return false;
        this.wCam = wCam;
        this.container = container;

        this.rt = new RenderTexture();
        this.rt.reset({ width: 4, height: 4 });

        const camNode = new Node("BusBakeCam");
        camNode.parent = wCam.node.parent;
        const cam = camNode.addComponent(Camera);
        cam.clearFlags = Camera.ClearFlag.SOLID_COLOR;
        cam.clearColor = new Color(0, 0, 0, 0);
        cam.visibility = BAKED_BUS_LAYER;
        // vẽ trước WCam trong cùng frame -> frame vừa đổi xe là ảnh đã mới, không nháy
        cam.priority = wCam.priority - 1;
        cam.targetTexture = this.rt;
        cam.enabled = false;
        this.bakeCam = cam;

        this.mat = new Material();
        this.mat.initialize({ effectAsset: effect });
        this.mat.setProperty("mainTexture", this.rt);

        const quadNode = new Node("BusImpostorQuad");
        quadNode.layer = Layers.Enum.DEFAULT;
        quadNode.parent = container;
        const mr = quadNode.addComponent(MeshRenderer);
        mr.shadowCastingMode = MeshRenderer.ShadowCastingMode.OFF;
        mr.receiveShadow = MeshRenderer.ShadowReceivingMode.OFF;
        mr.setSharedMaterial(this.mat, 0);
        this.quad = mr;

        this.msaaOn = this.hookPipeline();
        buses.forEach(b => this.bake(b));
        this.placeQuad(buses);
        return true;
    }

    // Chen pass MSAA cho camera chụp vào builtin pipeline: frame nào camera chụp bật thì tự dựng pass của nó
    // (MSAA -> resolve vào RenderTexture), các camera khác vẫn để pipeline gốc dựng như cũ.
    private hookPipeline(): boolean {
        const root = director.root;
        if(!root?.usesCustomPipeline || root.device.gfxAPI !== gfx.API.WEBGL2 || !rendering) return false;
        const builder = rendering.getCustomPipeline(macro.CUSTOM_PIPELINE_NAME) as any;
        if(!builder || typeof builder.setup !== 'function') return false;
        const orig = builder.setup;
        const self = this;
        const patched = function(this: any, cameras: renderer.scene.Camera[], ppl: rendering.BasicPipeline) {
            const cam = self.bakeCam?.camera;
            const i = cam ? cameras.indexOf(cam) : -1;
            if(i < 0) return orig.call(this, cameras, ppl);
            self.addMsaaPass(cam, ppl);
            const rest = cameras.slice();
            rest.splice(i, 1);
            return orig.call(this, rest, ppl);
        };
        builder.setup = patched;
        this.unhook = () => { if(builder.setup === patched) builder.setup = orig; };
        return true;
    }

    private static clear0 = new gfx.Color(0, 0, 0, 0);
    private static vp = new gfx.Viewport();
    private addMsaaPass(cam: renderer.scene.Camera, ppl: rendering.BasicPipeline) {
        const win = cam.window;
        const W = Math.max(Math.floor(win.width), 1), H = Math.max(Math.floor(win.height), 1);
        const n = this.msaaSamples as gfx.SampleCount;
        const RF = rendering.ResourceFlags, RR = rendering.ResourceResidency;
        // addTexture: có rồi thì chỉ cập nhật kích thước. MEMORYLESS: mẫu MSAA resolve xong là bỏ
        ppl.addTexture('BusBakeMsaaColor', gfx.TextureType.TEX2D, gfx.Format.RGBA8, W, H, 1, 1, 1, n, RF.COLOR_ATTACHMENT, RR.MEMORYLESS);
        ppl.addTexture('BusBakeMsaaDepth', gfx.TextureType.TEX2D, gfx.Format.DEPTH_STENCIL, W, H, 1, 1, 1, n, RF.DEPTH_STENCIL_ATTACHMENT, RR.MEMORYLESS);
        const pass = ppl.addMultisampleRenderPass(W, H, n, 0, 'default');
        pass.name = 'BusBakeMsaaPass';
        const vp = BusImpostor.vp;
        vp.left = 0; vp.top = 0; vp.width = W; vp.height = H;
        pass.setViewport(vp);
        pass.addRenderTarget('BusBakeMsaaColor', gfx.LoadOp.CLEAR, gfx.StoreOp.DISCARD, BusImpostor.clear0);
        pass.addDepthStencil('BusBakeMsaaDepth', gfx.LoadOp.CLEAR, gfx.StoreOp.DISCARD, 1, 0, gfx.ClearFlagBit.DEPTH_STENCIL);
        // giống forward pass của WCam: opaque + mask có đèn chính, rồi blend
        const light = cam.scene?.mainLight || undefined;
        pass.addQueue(rendering.QueueHint.NONE).addScene(cam, rendering.SceneFlags.OPAQUE | rendering.SceneFlags.MASK, light);
        pass.addQueue(rendering.QueueHint.BLEND).addScene(cam, rendering.SceneFlags.BLEND, light);
        pass.resolveRenderTarget('BusBakeMsaaColor', win.colorName);
    }

    /** đưa xe vào ảnh chụp (xe đứng yên, chưa vào slot) */
    bake(bus: Bus) {
        if(!bus?.isValid || this.baked.has(bus) || bus.slot || bus.moving) return;
        bus.node.walk(n => {
            if(!this.layers.has(n)) this.layers.set(n, n.layer);
            n.layer = BAKED_BUS_LAYER;
        });
        this.baked.add(bus);
        this.dirty = true;
    }

    /** xe bị bấm / bị va / sắp chuyển động -> thành xe 3D, chụp lại ảnh không còn xe đó */
    makeLive(bus: Bus) {
        if(!bus || !this.baked.has(bus)) return;
        this.baked.delete(bus);
        if(bus.isValid) bus.node.walk(n => {
            const l = this.layers.get(n);
            if(l === undefined) return;
            n.layer = l;
            this.layers.delete(n);
        });
        this.dirty = true;
    }

    isBaked(bus: Bus) { return this.baked.has(bus); }

    /** chụp lại (vd đổi màu / material xe) */
    refresh() { this.dirty = true; }

    // tấm ảnh nằm trong mặt phẳng node chứa xe, ngay dưới đáy xe thấp nhất, phủ hết bãi
    private placeQuad(buses: Bus[]) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, z0 = Infinity;
        const p = new Vec3();
        buses.forEach(b => {
            if(!b?.isValid) return;
            const box = b.getPickBox();
            if(!box) return;
            const [mn, mx] = box;
            for(let i = 0; i < 8; i++) {
                p.set(i & 1 ? mx.x : mn.x, i & 2 ? mx.y : mn.y, i & 4 ? mx.z : mn.z);
                Vec3.transformMat4(p, p, b.node.worldMatrix);
                this.container.inverseTransformPoint(p, p);
                x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
                y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
                z0 = Math.min(z0, p.z);
            }
        });
        if(!isFinite(x0)) { this.ground = null; return; }
        // phủ rộng hơn bãi: ảnh lấy theo vị trí pixel nên tấm to hơn không sao, chỗ không có xe bị bỏ (alpha = 0)
        const pad = Math.max(x1 - x0, y1 - y0) * 0.5;
        this.ground = [x0 - pad, y0 - pad, x1 + pad, y1 + pad, z0 - this.lift];
    }

    // 4 đỉnh của 6 mặt hộp, đỉnh i: bit 0 = x lớn, bit 1 = y lớn, bit 2 = z lớn
    private static faces = [[0, 2, 6, 4], [1, 3, 7, 5], [0, 1, 5, 4], [2, 3, 7, 6], [0, 1, 3, 2], [4, 5, 7, 6]];

    // dựng lại lưới theo các xe đang ở trong ảnh. Vẽ từ gần camera ra xa rồi mới tới tấm phẳng: mỗi pixel chỉ được vẽ 1 lần
    // (mặt sau bị loại vì độ sâu) nên viền nửa trong suốt không bị trộn đậm lên
    private buildMesh() {
        const m = this.wCam.node.worldMatrix;
        const back = new Vec3(m.m08, m.m09, m.m10);   // hướng từ cảnh về camera
        const boxes: { near: number, world: Vec3[], local: Vec3[] }[] = [];
        for(const b of this.baked) {
            const box = b.getPickBox();
            if(!box) continue;
            const [mn, mx] = box, world: Vec3[] = [], local: Vec3[] = [];
            let near = 0;
            for(let i = 0; i < 8; i++) {
                const p = new Vec3(i & 1 ? mx.x : mn.x, i & 2 ? mx.y : mn.y, i & 4 ? mx.z : mn.z);
                Vec3.transformMat4(p, p, b.node.worldMatrix);
                near += Vec3.dot(p, back);
                world.push(p);
                local.push(this.container.inverseTransformPoint(new Vec3(), p));
            }
            boxes.push({ near, world, local });
        }
        boxes.sort((a, b) => b.near - a.near);

        const positions: number[] = [], indices: number[] = [];
        const face = (ps: Vec3[]) => {
            const n = positions.length / 3;
            ps.forEach(p => positions.push(p.x, p.y, p.z));
            indices.push(n, n + 1, n + 2, n, n + 2, n + 3);
        };
        const mid = (ps: Vec3[]) => ps.reduce((o, p) => o.add(p), new Vec3()).multiplyScalar(1 / ps.length);
        boxes.forEach(({ world, local }) => {
            const c = mid(world);
            BusImpostor.faces.forEach(f => {
                // chỉ lấy mặt quay về camera
                if(Vec3.dot(mid(f.map(i => world[i])).subtract(c), back) > 1e-5) face(f.map(i => local[i]));
            });
        });
        if(this.ground) {
            const [x0, y0, x1, y1, z] = this.ground;
            face([new Vec3(x0, y0, z), new Vec3(x1, y0, z), new Vec3(x1, y1, z), new Vec3(x0, y1, z)]);
        }
        const old: Mesh = this.quad.mesh;
        this.quad.mesh = positions.length ? utils.MeshUtils.createMesh({ positions, indices }) : null;
        old?.destroy();
    }

    lateUpdate() {
        const w = this.wCam;
        if(!w?.isValid || !this.bakeCam) return;
        BusImpostor.fixInstancingUpload();
        // camera chụp chỉ bật đúng 1 frame
        if(this.camOn) {
            this.bakeCam.enabled = false;
            this.camOn = false;
        }
        for(const b of this.baked) if(!b?.isValid) { this.baked.delete(b); this.dirty = true; }

        const c = w.camera;
        const m = w.node.worldMatrix;
        const sig = [c?.width, c?.height, w.projection, w.orthoHeight, w.fov, w.fovAxis, w.near, w.far,
            m.m00, m.m01, m.m02, m.m04, m.m05, m.m06, m.m08, m.m09, m.m10, m.m12, m.m13, m.m14].join();
        if(sig !== this.sig) { this.sig = sig; this.dirty = true; }

        const any = this.baked.size > 0;
        if(this.quad.node.active !== any) this.quad.node.active = any;
        if(!this.dirty || !any || !c) return;
        this.dirty = false;
        this.buildMesh();
        if(this.layers.size > this.baked.size * 64) {
            // dọn node đã huỷ cùng xe
            for(const n of this.layers.keys()) if(!n.isValid) this.layers.delete(n);
        }

        const cam = this.bakeCam;
        const W = Math.max(1, Math.round(c.width)), H = Math.max(1, Math.round(c.height));
        const ortho = w.projection === Camera.ProjectionType.ORTHO;
        // MSAA: chụp cả màn hình, camera chụp đứng đúng chỗ WCam (shader xe có dùng vị trí camera -> dời camera là lệch màu vài đơn vị).
        // Không MSAA (chụp gấp 2): chỉ chụp vùng pixel có xe cho đỡ bộ nhớ (trực giao mới cắt được).
        let px0 = 0, py0 = 0, px1 = W, py1 = H;
        if(ortho && !this.msaaOn) [px0, py0, px1, py1] = this.screenRect(W, H);
        const pw = px1 - px0, ph = py1 - py0;
        const ss = this.msaaOn ? 1 : Math.max(1, Math.min(this.superSample, this.maxSize / pw, this.maxSize / ph));
        const rw = Math.max(1, Math.round(pw * ss)), rh = Math.max(1, Math.round(ph * ss));

        cam.node.setWorldRotation(w.node.worldRotation);
        cam.projection = w.projection;
        cam.fov = w.fov;
        cam.fovAxis = w.fovAxis;
        cam.near = w.near;
        cam.far = w.far;
        if(ortho && (px0 > 0 || py0 > 0 || px1 < W || py1 < H)) {
            // camera chụp nhìn đúng vùng [px0..px1] x [py0..py1] của WCam: dời tâm trong mặt phẳng camera, thu orthoHeight
            const oh = w.orthoHeight;
            const ox = ((px0 + px1) / W - 1) * oh * W / H;
            const oy = ((py0 + py1) / H - 1) * oh;
            const p = BusImpostor.tmpP;
            Vec3.transformMat4(p, p.set(ox, oy, 0), w.node.worldMatrix);
            cam.node.setWorldPosition(p);
            cam.orthoHeight = oh * ph / H;
        } else {
            cam.node.setWorldPosition(w.node.worldPosition);
            cam.orthoHeight = w.orthoHeight;
        }
        if(this.rt.width !== rw || this.rt.height !== rh) {
            this.rt.resize(rw, rh);
            cam.targetTexture = this.rt;
            this.mat.setProperty("mainTexture", this.rt);
        }
        // shader: uv ảnh = (ndc màn hình - tâm vùng) * (màn hình / vùng)
        this.rect.set((px0 + px1) / W - 1, (py0 + py1) / H - 1, W / pw, H / ph);
        this.mat.setProperty("rect", this.rect);
        cam.enabled = true;
        this.camOn = true;
    }

    // khung pixel (nguyên, gốc dưới-trái) trên màn hình WCam bao các xe đang chụp, nới 2px
    private screenRect(W: number, H: number): number[] {
        const w = this.wCam, oh = w.orthoHeight, hw = oh * W / H;
        const inv = Mat4.invert(BusImpostor.tmpM, w.node.worldMatrix);
        const p = BusImpostor.tmpP;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for(const b of this.baked) {
            const box = b.getPickBox();
            if(!box) continue;
            const [mn, mx] = box;
            const m = b.node.worldMatrix;
            for(let i = 0; i < 8; i++) {
                p.set(i & 1 ? mx.x : mn.x, i & 2 ? mx.y : mn.y, i & 4 ? mx.z : mn.z);
                Vec3.transformMat4(p, p, m);
                Vec3.transformMat4(p, p, inv);
                const sx = (p.x / hw * 0.5 + 0.5) * W, sy = (p.y / oh * 0.5 + 0.5) * H;
                if(sx < x0) x0 = sx; if(sx > x1) x1 = sx;
                if(sy < y0) y0 = sy; if(sy > y1) y1 = sy;
            }
        }
        if(!isFinite(x0)) return [0, 0, W, H];
        const r = [Math.floor(x0) - 2, Math.floor(y0) - 2, Math.ceil(x1) + 2, Math.ceil(y1) + 2];
        r[0] = Math.max(0, r[0]); r[1] = Math.max(0, r[1]); r[2] = Math.min(W, r[2]); r[3] = Math.min(H, r[3]);
        if(r[2] - r[0] < 1 || r[3] - r[1] < 1) return [0, 0, W, H];
        return r;
    }

    // Lỗi engine 3.8 (custom/web-pipeline-types.ts, RenderInstancingQueue): sort() xếp lại mảng instanceBuffers nhưng
    // uploadBuffers() vẫn lấy buffer theo chỉ số cũ trong passInstances -> có buffer bị bỏ không upload, GPU vẫn giữ dữ liệu
    // + instanceCount của lần dùng trước. RenderQueue được tái dùng giữa các camera nên camera chụp (chỉ bật 1 frame) vẽ lại
    // bánh xe / mũi tên (material instancing) của xe đã thành 3D ở chỗ cũ -> dính vào ảnh = vết xe trên bãi.
    // Sửa: upload mọi buffer có model trong frame này (đúng tập recordCommandBuffer sẽ vẽ).
    private static instancingFixed = false;
    private static fixInstancingUpload() {
        if(BusImpostor.instancingFixed) return;
        const queues = (director.root?.pipeline as any)?._executor?._context?.culling?.renderQueues;
        const q = queues?.[0]?.opaqueInstancingQueue;
        if(!q) return;   // pipeline chưa dựng queue nào -> frame sau thử lại
        BusImpostor.instancingFixed = true;
        const proto = Object.getPrototypeOf(q);
        if(typeof proto.uploadBuffers !== 'function' || !Array.isArray(q.instanceBuffers)) return;
        proto.uploadBuffers = function(this: any, cmdBuffer: gfx.CommandBuffer) {
            for(const ib of this.instanceBuffers) if(ib.hasPendingModels) ib.uploadBuffers(cmdBuffer);
        };
    }

    onDestroy() {
        this.unhook?.();
        this.unhook = null;
        this.bakeCam?.node.isValid && this.bakeCam.node.destroy();
        this.quad?.mesh?.destroy();
        this.quad?.node.isValid && this.quad.node.destroy();
        this.rt?.destroy();
        this.mat?.destroy();
    }
}
