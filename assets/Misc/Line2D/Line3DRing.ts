import { _decorator, CCInteger, Color, Component, Enum, Material, Mesh, MeshRenderer, Node, Vec3, utils } from 'cc';
import { EDITOR } from 'cc/env';
import { generateSmoothPoints } from './Line2D';

const { ccclass, property, executeInEditMode } = _decorator;

export type RingPose = { pos: Vec3; tangent: Vec3; up: Vec3 };
/** 1 lối ra của map SnakeLoop: [đầu, cuối] quãng đường (tính từ đầu vào) + node đích người đi tới */
export type RingExit = { range: number[]; node: Node; end: Vec3 };

/**
 * Hình dạng đường:
 * - Spiral: xoắn ốc (V37), lối ra exitFromPoint → exitToPoint, đường ra nối bằng RingExitRoad.
 * - SnakeLoop: đường rắn uốn lượn (Points) đổ vào 1 vòng khép kín (Loop Points), cạnh vòng có nhiều lối ra
 *   (mỗi node con của Exit Points = 1 lối ra, lối ra thứ k dẫn xuống slot thứ k).
 */
export enum RingShape { Spiral, SnakeLoop }
Enum(RingShape);
const isSpiral = function (this: Line3DRing) { return this.shape == RingShape.Spiral; };
const isSnake = function (this: Line3DRing) { return this.shape == RingShape.SnakeLoop; };

/** Local XY = mặt bằng, +Z = cao độ, cùng hệ trục với gameplay BusJam. */
@ccclass('Line3DRing')
@executeInEditMode(true)
export class Line3DRing extends Component {
    /** node event: đường vừa dựng lại (đổi Point / thông số) */
    static readonly REBUILT = 'line3dring-rebuilt';
    @property({ type: RingShape, tooltip: 'Hình dạng đường:\n- Spiral: xoắn ốc, 1 lối ra (exitFromPoint → exitToPoint).\n- SnakeLoop: đường rắn (node con của Points, từ đầu vào tới chỗ nhập vòng) đổ vào vòng khép kín (node con của Loop Points, theo chiều chạy), mỗi node con của Exit Points là 1 lối ra.\nMọi point kéo tay được, đường tự dựng lại.' })
    shape = RingShape.Spiral;
    @property({ type: Node, visible: isSnake, tooltip: 'Vòng khép kín: các node con theo thứ tự = chiều chạy của người (point cuối tự nối về point đầu).\nPoint cuối của đường rắn (Points) đặt gần vòng: đó là chỗ nhập vòng, người chạy 1 vòng rồi về lại chỗ này thì thu nhỏ và hiện lại ở đầu đường rắn.' })
    loopNodes: Node = null;
    @property({ type: Node, visible: isSnake, tooltip: 'Mỗi node con = 1 lối ra, đặt ở chỗ người đi tới sau khi rời vòng (đầu ống ra, ngay trên slot).\nTường ngoài của vòng mở ra ở điểm vòng gần node nhất, có ống nối từ vòng tới node.\nLối ra thứ k (thứ tự node con) dẫn tới slot thứ k (thứ tự slot trong scene).' })
    exitNodes: Node = null;
    @property({ min: 0.1, visible: isSnake, tooltip: 'Bề ngang mỗi lối ra / hộp ra (đơn vị local).' }) exitWidth = 0.6;
    @property({ min: 0, visible: isSnake, tooltip: 'Row đầu hàng chờ trên đường rắn đứng lùi cách mép ngoài vòng chừng này (đơn vị local), để không đè lên người đang chạy trên vòng.' }) holdGap = 0.3;
    @property({ min: 0.5, visible: isSpiral }) radius = 1.6;
    @property({ min: 0.25, max: 6, visible: isSpiral }) turns = 3;
    @property({ min: 0.1, visible: isSpiral, tooltip: 'Chênh cao từ đầu vào tới đầu ra.' }) height = 3.6;
    @property({ visible: isSpiral }) startAngle = 90;
    @property({ visible: isSpiral, tooltip: 'Chiều xoáy khi nhìn từ trên xuống, tính từ đầu vào.' }) clockwise = true;
    @property({ min: 0.1 }) width = 1.5;
    @property({ min: 0.01 }) thickness = 0.12;
    @property({ min: 0.005 }) rimWidth = 0.06;
    @property({ min: 0, tooltip: 'Gờ mép trong.' }) rimHeight = 0.06;
    @property({ min: 0, tooltip: 'Tường mép ngoài, cao hơn gờ trong để thành tháp nhìn dày như ảnh mẫu.' }) outerWallHeight = 0.16;
    @property({ min: 0, visible: isSpiral }) entranceLength = 3;
    @property({ min: 0, visible: isSpiral }) exitLength = 2.5;
    @property({ type: CCInteger, min: 4, max: 24 }) smoothStep = 24;
    @property({ visible: isSpiral, tooltip: 'Bật để dựng đường theo các node con của Points (kéo tay được). Đổi thông số xoắn ốc sẽ rải lại các point theo hình mới.' })
    useCustomPoints = false;
    @property({ type: Node, tooltip: 'Spiral: các point của đường xoắn ốc.\nSnakeLoop: các point của đường rắn, từ đầu vào (trên cùng) tới chỗ nhập vòng.' }) pointNodes: Node = null;
    @property({ type: CCInteger, min: -1, visible: isSpiral, tooltip: 'Lối ra của human: bỏ tường ngoài từ point này... (-1 = không có lối ra)' })
    exitFromPoint = 38;
    @property({ type: CCInteger, min: -1, visible: isSpiral, tooltip: '...tới point này (theo thứ tự node con của Points).' })
    exitToPoint = 40;
    @property(MeshRenderer) meshRenderer: MeshRenderer = null;
    @property(Color) roadColor = new Color(68, 72, 98, 255);
    @property(Color) rimColor = new Color(244, 242, 251, 255);
    @property({ type: Color, visible: isSnake, tooltip: 'Màu thành bên khối đường 3D (mặt dày nhìn thấy khi camera nghiêng) + mặt trước hộp lối ra.\nNên đậm hơn hẳn ảnh nền để khối đường tách khỏi nền.' }) sideColor = new Color(150, 146, 186, 255);
    @property({ tooltip: 'Hướng chiếu sáng giả (local), đổ bóng bake vào vertex color.' }) lightDir = new Vec3(-0.35, -0.6, 0.75);
    @property({ min: 0, max: 1 }) ambient = 0.55;
    @property({ min: 0, max: 0.8, tooltip: 'Tầng thấp tối dần để các vòng chồng nhau tách lớp.' }) depthShade = 0.25;

    totalLength = 0;
    /** SnakeLoop: quãng đường (tính từ đầu đường rắn) nơi vòng bắt đầu; phần sau đó là đúng 1 vòng khép kín dài loopLength */
    loopStart = 0;
    loopLength = 0;
    /** SnakeLoop: chỗ row đầu hàng chờ trên đường rắn đứng đợi ô trống của vòng (mép ngoài vòng) */
    snakeHold = 0;
    private samples: Vec3[] = [];
    // khoảng mẫu [đầu, cuối] của lối ra (không có tường ngoài), null = không có
    private exitSamples: number[] = null;
    private distances: number[] = [];
    // SnakeLoop: các lối ra (theo thứ tự node con của exitNodes)
    private exits: RingExit[] = [];
    // khoảng cao độ của đường, cho depthShade
    private zMin = 0;
    private zRange = 1;
    private mesh: Mesh = null;
    private material: Material = null;
    private signature = '';
    private spiralSignature = '';

    onLoad() {
        // Point chỉ là tay nắm để chỉnh trong editor.
        if (!EDITOR) [this.pointNodes, this.loopNodes, this.exitNodes].forEach(p => p?.children.forEach(n => {
            n.getComponentsInChildren(MeshRenderer).forEach(r => r.enabled = false);
        }));
    }

    onEnable() { this.signature = ''; }

    lateUpdate() {
        if (EDITOR && this.shape == RingShape.Spiral) {
            const spiral = JSON.stringify([this.radius, this.turns, this.height, this.startAngle, this.clockwise,
                this.entranceLength, this.exitLength]);
            // Lần đầu sau khi load chỉ ghi nhận, để không đè các point đã kéo tay.
            if (spiral !== this.spiralSignature && (this.spiralSignature || !this.useCustomPoints)) this.syncPoints(this.makeControls());
            this.spiralSignature = spiral;
        }
        const signature = JSON.stringify([
            this.radius, this.turns, this.height, this.startAngle, this.clockwise, this.width, this.thickness,
            this.rimWidth, this.rimHeight, this.outerWallHeight, this.entranceLength, this.exitLength, this.smoothStep,
            this.useCustomPoints, this.roadColor, this.rimColor, this.sideColor, this.lightDir, this.ambient, this.depthShade,
            this.exitFromPoint, this.exitToPoint, this.pointNodes?.children.length,
            this.useCustomPoints || this.shape ? this.pointNodes?.children.map(n => n.active && n.worldPosition) : null,
            this.useCustomPoints || this.shape ? this.node.worldMatrix : null,
            this.shape, this.exitWidth, this.holdGap,
            this.shape ? this.loopNodes?.children.map(n => n.active && n.worldPosition) : null,
            this.shape ? this.exitNodes?.children.map(n => n.active && n.worldPosition) : null,
        ]);
        if (signature !== this.signature) {
            this.rebuild();
            this.signature = signature;
            // báo cho Game xếp lại người trên ring ngay trong frame này (editor: kéo Point là thấy người đi theo)
            this.node.emit(Line3DRing.REBUILT);
        }
    }

    /** Đường mở: đầu vào ở tầng trên, đầu ra ở tầng dưới, không teleport về đầu vòng. */
    makeControls(): Vec3[] {
        const radius = Math.max(0.5, this.radius);
        const turns = Math.max(0.25, Math.min(6, this.turns));
        const angle = this.startAngle * Math.PI / 180, dir = this.clockwise ? -1 : 1;
        const count = Math.max(8, Math.ceil(turns * 20));
        const start = new Vec3(radius * Math.cos(angle), radius * Math.sin(angle), this.height);
        const tangent = new Vec3(-Math.sin(angle) * dir, Math.cos(angle) * dir, 0);
        const controls: Vec3[] = [];
        if (this.entranceLength > 0) {
            controls.push(start.clone().subtract(tangent.clone().multiplyScalar(this.entranceLength)));
            controls.push(start.clone().subtract(tangent.clone().multiplyScalar(this.entranceLength * 0.45)));
        }
        for (let i = 0; i <= count; i++) {
            const t = i / count, a = angle + dir * t * turns * Math.PI * 2;
            controls.push(new Vec3(radius * Math.cos(a), radius * Math.sin(a), this.height * (1 - t)));
        }
        const end = controls[controls.length - 1];
        const a = angle + dir * turns * Math.PI * 2;
        const forward = new Vec3(-Math.sin(a) * dir, Math.cos(a) * dir, 0);
        if (this.exitLength > 0) {
            controls.push(end.clone().add(forward.clone().multiplyScalar(this.exitLength * 0.5)));
            controls.push(end.clone().add(forward.clone().multiplyScalar(this.exitLength)));
        }
        return controls;
    }

    init() { if (!this.samples.length) this.rebuild(); }

    rebuild() {
        if (!this.meshRenderer) return;
        this.exits = [];
        this.loopStart = this.loopLength = this.snakeHold = 0;
        if (this.shape == RingShape.SnakeLoop) { this.rebuildSnakeLoop(); return; }
        const controls = this.useCustomPoints
            ? (this.pointNodes?.children || []).map(n => this.node.inverseTransformPoint(new Vec3(), n.worldPosition))
            : this.makeControls();
        const unique = controls.filter((p, i) => !i || Vec3.distance(p, controls[i - 1]) > 0.00001);
        const sampled = generateSmoothPoints(unique, Math.max(4, Math.min(24, Math.round(this.smoothStep))), 0);
        // Mỗi mẫu cần tối đa 40 đỉnh; giữ index buffer dưới 65535 kể cả khi tăng số vòng.
        this.samples = sampled.length <= 1600 ? sampled : Array.from({length: 1600},
            (_, i) => sampled[Math.round(i * (sampled.length - 1) / 1599)]);
        this.distances = [0];
        this.totalLength = 0;
        for (let i = 1; i < this.samples.length; i++) {
            this.totalLength += Vec3.distance(this.samples[i - 1], this.samples[i]);
            this.distances.push(this.totalLength);
        }
        this.exitSamples = this.findExitSamples();
        if (this.samples.length < 2) {
            this.meshRenderer.mesh = null;
            this.mesh?.destroy();
            this.mesh = null;
            return;
        }

        const positions: number[] = [], normals: number[] = [], colors: number[] = [], indices: number[] = [];
        // Bên phải tiếp tuyến là phía ngoài khi xoáy ngược chiều kim đồng hồ.
        const out = this.clockwise ? -1 : 1;
        const half = Math.max(0.1, Math.min(this.width, (this.useCustomPoints ? Infinity : this.radius * 2 - 0.2))) / 2;
        const rim = Math.min(half * 0.4, Math.max(0.005, this.rimWidth));
        const depth = Math.max(0.01, this.thickness), inner = Math.max(0, this.rimHeight);
        const wall = Math.max(inner, this.outerWallHeight);
        // Mặt cắt [độ lệch về phía ngoài, cao độ, loại mặt]: 0 = lòng đường, 1 = gờ/tường, 2 = thân dưới.
        const profile: number[][] = [
            [-half, -depth], [-half, 0, 2], [-half, inner, 1], [-half + rim, inner, 1], [-half + rim, 0, 1],
            [half - rim, 0, 0], [half - rim, wall, 1], [half, wall, 1], [half, 0, 1], [half, -depth, 1], [-half, -depth, 2],
        ];
        const zs = this.samples.map(p => p.z);
        this.zMin = Math.min(...zs);
        this.zRange = Math.max(1e-4, Math.max(...zs) - this.zMin);
        const tint = (c: Color, normal: Vec3, z: number) => this.shade(c, normal, z);
        const at = (i: number, offset: number, lift: number) => {
            const p = this.samples[i], side = this.sideAt(i);
            return new Vec3(p.x + side.x * offset * out, p.y + side.y * offset * out, p.z + lift);
        };
        const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: Color) => {
            const base = positions.length / 3;
            // Mặt cắt đi theo chiều kim đồng hồ nên lấy c-a × b-a để pháp tuyến hướng ra ngoài khối.
            const normal = Vec3.cross(new Vec3(), c.clone().subtract(a), b.clone().subtract(a)).normalize();
            if (out < 0) Vec3.negate(normal, normal);
            const rgba = tint(color, normal, (a.z + b.z + c.z + d.z) / 4);
            for (const p of [a, b, c, d]) {
                positions.push(p.x, p.y, p.z);
                normals.push(normal.x, normal.y, normal.z);
                colors.push(...rgba);
            }
            indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
        };
        // Lối ra: hạ tường ngoài xuống bằng mặt đường, gờ trên cùng tô màu đường để thành 1 khoảng hở.
        const gapProfile = profile.map((p, j) => j >= 6 && j <= 7 ? [p[0], 0, 0] : p);
        const [g0, g1] = this.exitSamples || [-1, -1];
        for (let i = 1; i < this.samples.length; i++) {
            const prof = i > g0 && i <= g1 ? gapProfile : profile;
            for (let j = 1; j < prof.length; j++) {
                const a = prof[j - 1], b = prof[j];
                if (Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6) continue;
                quad(at(i - 1, a[0], a[1]), at(i, a[0], a[1]), at(i, b[0], b[1]), at(i - 1, b[0], b[1]),
                    b[2] === 1 ? this.rimColor : this.roadColor);
            }
        }
        // bịt 2 đầu tường ở mép lối ra
        for (const i of g0 >= 0 ? [g0, g1] : []) {
            quad(at(i, half - rim, 0), at(i, half - rim, wall), at(i, half, wall), at(i, half, 0), this.rimColor);
        }
        const last = this.samples.length - 1;
        quad(at(0, -half, 0), at(0, half, 0), at(0, half, -depth), at(0, -half, -depth), this.roadColor);
        quad(at(last, -half, -depth), at(last, half, -depth), at(last, half, 0), at(last, -half, 0), this.roadColor);
        this.applyMesh(positions, normals, colors, indices);
    }

    private applyMesh(positions: number[], normals: number[], colors: number[], indices: number[]) {
        const mesh = utils.MeshUtils.createMesh({ positions, normals, colors, indices });
        if (!this.material) {
            this.material = new Material();
            // Pass 1 là planar-shadow: để nguyên state gốc (không ghi depth, stencil chống chồng bóng).
            const opaque = { rasterizerState: { cullMode: 0 }, depthStencilState: { depthTest: true, depthWrite: true } };
            this.material.initialize({ effectName: 'builtin-unlit', defines: { USE_VERTEX_COLOR: true },
                states: [opaque, {}, opaque] });
        }
        this.meshRenderer.setSharedMaterial(this.material, 0);
        this.meshRenderer.mesh = mesh;
        this.mesh?.destroy();
        this.mesh = mesh;
    }

    private clearMesh() {
        this.samples = [];
        this.distances = [0];
        this.totalLength = 0;
        this.exitSamples = null;
        this.meshRenderer.mesh = null;
        this.mesh?.destroy();
        this.mesh = null;
    }

    /**
     * SnakeLoop: đường người chạy = đường rắn (Points) → cua vào vòng → 1 vòng (Loop Points) về lại chỗ nhập vòng.
     * Mesh = đường rắn (hở) + vòng khép kín (tường ngoài mở ở chỗ nhập vòng và ở từng lối ra) + ống ra của từng lối ra.
     */
    private rebuildSnakeLoop() {
        const step = Math.max(4, Math.min(24, Math.round(this.smoothStep)));
        const local = (p: Node) => (p?.children || []).filter(n => n.active)
            .map(n => this.node.inverseTransformPoint(new Vec3(), n.worldPosition))
            .filter((p, i, a) => !i || Vec3.distance(p, a[i - 1]) > 0.00001);
        const snakeC = local(this.pointNodes), loopC = local(this.loopNodes);
        if (loopC.length > 2 && Vec3.distance(loopC[0], loopC[loopC.length - 1]) < 0.00001) loopC.pop();
        if (loopC.length < 3) { this.clearMesh(); return; }

        // vòng khép kín: Catmull-Rom nối vòng, N mẫu (không lặp mẫu đầu ở cuối)
        // lấy mẫu dày gấp đôi đường rắn để mép các chỗ hở tường (nhập vòng, lối ra) khít
        const loop = Line3DRing.smoothClosed(loopC, 0.04);
        const N = loop.length;
        let area = 0;
        for (let i = 0; i < N; i++) { const a = loop[i], b = loop[(i + 1) % N]; area += a.x * b.y - b.x * a.y; }
        // bên phải tiếp tuyến (sideOf) là phía ngoài khi vòng chạy ngược chiều kim đồng hồ
        const out = area > 0 ? 1 : -1;
        const half = Math.max(0.1, this.width) / 2;
        const rim = Math.min(half * 0.4, Math.max(0.005, this.rimWidth));
        const flat = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y);
        const nearest = (pts: Vec3[], p: Vec3) => {
            let best = 0, bd = Infinity;
            pts.forEach((s, i) => { const d = flat(s, p); if (d < bd) { bd = d; best = i; } });
            return best;
        };

        // ---- đường người chạy ----
        const path: Vec3[] = [], loopIdx: number[] = [];
        const push = (p: Vec3, li: number) => {
            if (path.length && Vec3.distance(p, path[path.length - 1]) < 1e-5) return;
            path.push(p.clone()); loopIdx.push(li);
        };
        let snake: Vec3[] = [], join = -1, holdIdx = 0, loopIdx0 = 0;
        if (snakeC.length >= 2) {
            snake = generateSmoothPoints(snakeC, step, 0);
            join = nearest(loop, snakeC[snakeC.length - 1]);
            const P = loop[join], r = half;
            // bỏ đoạn cuối đường rắn và đoạn đầu vòng trong bán kính r quanh chỗ nhập vòng, nối bằng 1 đường cong
            let e = snake.length - 1;
            while (e > 0 && flat(snake[e], P) < r) e--;
            let s = join;
            for (let k = 0; k < N && flat(loop[s], P) < r; k++) s = (s + 1) % N;
            for (let i = 0; i <= e; i++) push(snake[i], -1);
            // đầu hàng chờ đứng lùi khỏi mép ngoài vòng holdGap
            holdIdx = path.length - 1;
            while (holdIdx > 0 && flat(path[holdIdx], P) < r + this.holdGap) holdIdx--;
            const A = snake[e], B = loop[s], m = 10;
            for (let t = 1; t < m; t++) {
                const u = t / m, a = (1 - u) * (1 - u), b = 2 * u * (1 - u), c = u * u;
                push(new Vec3(A.x * a + P.x * b + B.x * c, A.y * a + P.y * b + B.y * c, A.z * a + P.z * b + B.z * c), -1);
            }
            // đúng 1 vòng khép kín bắt đầu từ B (về lại B), người chạy vòng mãi trên đoạn này
            loopIdx0 = path.length;
            for (let k = 0, i = s; k <= N; k++, i = (i + 1) % N) push(loop[i], i);
        } else {
            for (let i = 0; i <= N; i++) push(loop[i % N], i % N);
        }
        this.samples = path;
        this.distances = [0];
        this.totalLength = 0;
        for (let i = 1; i < path.length; i++) {
            this.totalLength += Vec3.distance(path[i - 1], path[i]);
            this.distances.push(this.totalLength);
        }
        this.exitSamples = null;
        this.loopStart = this.distances[Math.min(loopIdx0, path.length - 1)];
        this.loopLength = this.totalLength - this.loopStart;
        this.snakeHold = this.distances[holdIdx];

        // ---- lối ra: mỗi node 1 ống thẳng góc với cạnh vòng, thẳng hàng với node ----
        const loopSides = Line3DRing.sidesOf(loop, true);
        const exitW = Math.max(0.1, this.exitWidth);
        const exitNodes = (this.exitNodes?.children || []).filter(n => n.active);
        const chutes: { from: Vec3; to: Vec3 }[] = [];
        for (const node of exitNodes) {
            const to = this.node.inverseTransformPoint(new Vec3(), node.worldPosition);
            const c = nearest(loop, to);
            // Q: điểm trên đường giữa vòng thẳng hàng với node (mẫu vòng gần nhất có thể lệch vài cm)
            const sd = loopSides[c], t = new Vec3(-sd.y, sd.x, 0);
            const k = (to.x - loop[c].x) * t.x + (to.y - loop[c].y) * t.y;
            const Q = new Vec3(loop[c].x + t.x * k, loop[c].y + t.y * k, loop[c].z);
            // quãng đường (trên vòng) mà người đi ngang qua miệng ống
            const range: number[] = [];
            loopIdx.forEach((li, i) => { if (li >= 0 && flat(loop[li], Q) < exitW / 2) range.push(this.distances[i]); });
            const side = sd.clone().multiplyScalar(out);
            const len = Math.max(0.01, (to.x - Q.x) * side.x + (to.y - Q.y) * side.y);
            const end = new Vec3(Q.x + side.x * len, Q.y + side.y * len, to.z);
            if (range.length) this.exits.push({ range: [Math.min(...range), Math.max(...range)], node,
                end: Vec3.transformMat4(new Vec3(), end, this.node.worldMatrix) });
            chutes.push({ from: Q, to: end });
        }

        // ---- mesh: khối đường 3D như ảnh mẫu ----
        // Mặt đường (roadColor) của vòng / đường rắn / ống ra nằm cùng 1 mặt phẳng z = 0, chồng lên nhau thành 1 mặt liền.
        // Gờ (rimColor, cao rimHeight) + thành bên (dày thickness) chỉ dựng dọc biên ngoài của cả khối: đoạn mép nằm
        // trong lòng 1 đường khác (chỗ đường rắn nhập vòng, miệng ống ra) bị cắt bỏ -> chỗ nối liền, không có tường chắn.
        const positions: number[] = [], normals: number[] = [], colors: number[] = [], indices: number[] = [];
        this.zMin = 0;
        this.zRange = 0;
        const lipH = Math.max(0, this.rimHeight), depth = Math.max(0.01, this.thickness);
        const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: Color, normal: Vec3) => {
            const base = positions.length / 3, col = this.shade(color, normal, 0);
            for (const p of [a, b, c, d]) { positions.push(p.x, p.y, p.z); normals.push(normal.x, normal.y, normal.z); colors.push(...col); }
            indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
        };
        const up = (p: Vec3, h: number) => new Vec3(p.x, p.y, p.z + h);
        const UPN = new Vec3(0, 0, 1);
        const sideColor = this.sideColor;
        const W = Math.max(0.1, this.width);
        type Layer = { pts: Vec3[]; closed: boolean; w: number; min: Vec3; max: Vec3 };
        const layers: Layer[] = [];
        const addLayer = (pts: Vec3[], closed: boolean, w: number) => {
            if (pts.length < 2) return;
            const min = new Vec3(Infinity, Infinity, 0), max = new Vec3(-Infinity, -Infinity, 0);
            pts.forEach(p => { min.x = Math.min(min.x, p.x); min.y = Math.min(min.y, p.y); max.x = Math.max(max.x, p.x); max.y = Math.max(max.y, p.y); });
            layers.push({ pts, closed, w, min, max });
        };
        // đoạn thẳng chia nhỏ để chỗ cắt gờ đúng mép
        const dense = (a: Vec3, b: Vec3) => {
            const n = Math.max(1, Math.ceil(flat(a, b) / 0.04));
            return Array.from({ length: n + 1 }, (_, i) => Vec3.lerp(new Vec3(), a, b, i / n));
        };
        addLayer(loop, true, W);
        // đường rắn kết thúc đúng trên đường giữa vòng (mép trong vòng không bị cắt)
        if (snake.length >= 2) addLayer(join >= 0 ? snake.slice(0, -1).concat([loop[join].clone()]) : snake, false, W);
        const chuteLayers: Layer[] = [];
        for (const c of chutes) {
            if (flat(c.from, c.to) <= 0.01) continue;
            addLayer(dense(c.from, c.to), false, exitW);
            chuteLayers.push(layers[layers.length - 1]);
        }
        const segDist = (p: Vec3, a: Vec3, b: Vec3) => {
            const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
            const t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
            return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
        };
        // p nằm trong lòng 1 đường khác (không tính đường self)
        const insideOther = (p: Vec3, self: Layer, ignore: Layer = null) => layers.some(L => {
            if (L === self || L === ignore) return false;
            const r = L.w / 2 - 0.005;
            if (p.x < L.min.x - r || p.x > L.max.x + r || p.y < L.min.y - r || p.y > L.max.y + r) return false;
            const n = L.pts.length;
            for (let i = 1; i <= (L.closed ? n : n - 1); i++) if (segDist(p, L.pts[i - 1], L.pts[i % n]) < r) return true;
            return false;
        });
        // 1 đoạn gờ + thành bên giữa 2 mẫu (o = mép ngoài, i = mép trong của gờ)
        const lip = (oA: Vec3, iA: Vec3, oB: Vec3, iB: Vec3) => {
            const outN = new Vec3(oA.x + oB.x - iA.x - iB.x, oA.y + oB.y - iA.y - iB.y, 0).normalize();
            const inN = outN.clone().multiplyScalar(-1);
            quad(up(oA, lipH), up(oB, lipH), up(iB, lipH), up(iA, lipH), this.rimColor, UPN);
            if (lipH > 0) quad(iA, iB, up(iB, lipH), up(iA, lipH), this.rimColor, inN);
            quad(up(oA, -depth), up(oB, -depth), up(oB, lipH), up(oA, lipH), sideColor, outN);
        };
        // đầu gờ bị cắt: bịt mặt cắt
        const cap = (o: Vec3, i: Vec3, dir: Vec3) => {
            if (lipH > 0) quad(o, i, up(i, lipH), up(o, lipH), this.rimColor, dir);
        };
        // hộp lối ra nằm sát bên phía sg của hộp A (song song, cách tâm đúng tổng nửa bề ngang) -> { L, off = khoảng cách tâm }
        const adjacentBox = (A: Layer, side: Vec3, sg: number) => {
            const a0 = A.pts[0], a1 = A.pts[A.pts.length - 1];
            const fa = new Vec3(a1.x - a0.x, a1.y - a0.y, 0).normalize(), ca = Vec3.lerp(new Vec3(), a0, a1, 0.5);
            for (const B of chuteLayers) {
                if (B === A) continue;
                const b0 = B.pts[0], b1 = B.pts[B.pts.length - 1];
                const fb = new Vec3(b1.x - b0.x, b1.y - b0.y, 0).normalize(), cb = Vec3.lerp(new Vec3(), b0, b1, 0.5);
                if (Vec3.dot(fa, fb) < 0.99) continue;
                const dx = cb.x - ca.x, dy = cb.y - ca.y;
                const off = (dx * side.x + dy * side.y) * sg, along = dx * fa.x + dy * fa.y;
                if (off > 0 && Math.abs(off - (A.w + B.w) / 2) < 0.1 && Math.abs(along) < 0.3) return { L: B, off };
            }
            return null;
        };
        for (const Lr of layers) {
            const { pts, closed, w } = Lr, n = pts.length, sides = Line3DRing.sidesOf(pts, closed);
            const box = chuteLayers.includes(Lr);
            // hộp lối ra: đáy hộp bắt đầu đúng mép ngoài vòng (không chồng lên mặt vòng -> không nháy màu)
            if (box) {
                const a = pts[0], b = pts[n - 1];
                const f = new Vec3(b.x - a.x, b.y - a.y, 0).normalize(), sd = new Vec3(-f.y, f.x, 0).multiplyScalar(w / 2);
                const m = a.clone().add(f.clone().multiplyScalar(W / 2));
                // cùng màu lòng đường
                quad(m.clone().subtract(sd), m.clone().add(sd), b.clone().add(sd), b.clone().subtract(sd), this.roadColor, UPN);
            }
            // mặt đường
            const base = positions.length / 3, col = this.shade(this.roadColor, UPN, 0);
            if (!box) pts.forEach((p, i) => {
                for (const o of [-w / 2, w / 2]) { positions.push(p.x + sides[i].x * o, p.y + sides[i].y * o, p.z); normals.push(0, 0, 1); colors.push(...col); }
            });
            if (!box) for (let i = 1; i <= (closed ? n : n - 1); i++) {
                const a = base + (i - 1) * 2, b = base + (i % n) * 2;
                indices.push(a, a + 1, b + 1, a, b + 1, b);
            }
            // gờ + thành bên ở 2 mép
            const r = Math.min(w * 0.4, rim);
            for (const sg of [-1, 1]) {
                // 2 hộp lối ra sát nhau: chỉ dựng 1 vách ngăn chung (hộp đứng trước dựng, phủ tới mép gờ của hộp kia)
                let outer = w / 2, ignore: Layer = null;
                const nb = box ? adjacentBox(Lr, sides[0], sg) : null;
                if (nb) {
                    if (chuteLayers.indexOf(nb.L) < chuteLayers.indexOf(Lr)) continue;
                    outer = nb.off - nb.L.w / 2 + Math.min(nb.L.w * 0.4, rim);
                    ignore = nb.L;
                }
                const O = pts.map((p, i) => new Vec3(p.x + sides[i].x * sg * outer, p.y + sides[i].y * sg * outer, p.z));
                const I = pts.map((p, i) => new Vec3(p.x + sides[i].x * sg * (w / 2 - r), p.y + sides[i].y * sg * (w / 2 - r), p.z));
                const keep = O.map(p => !insideOther(p, Lr, ignore));
                for (let k = 1; k <= (closed ? n : n - 1); k++) {
                    const a = k - 1, b = k % n;
                    if (keep[a] && keep[b]) { lip(O[a], I[a], O[b], I[b]); continue; }
                    if (!keep[a] && !keep[b]) continue;
                    // tìm đúng chỗ mép đi vào lòng đường khác
                    let lo = 0, hi = 1;
                    for (let it = 0; it < 10; it++) {
                        const mid = (lo + hi) / 2;
                        const inside = insideOther(Vec3.lerp(new Vec3(), O[a], O[b], mid), Lr, ignore);
                        if (inside === keep[a]) hi = mid; else lo = mid;
                    }
                    const t = (lo + hi) / 2, oT = Vec3.lerp(new Vec3(), O[a], O[b], t), iT = Vec3.lerp(new Vec3(), I[a], I[b], t);
                    const dir = new Vec3(O[b].x - O[a].x, O[b].y - O[a].y, 0).normalize();
                    if (keep[a]) { lip(O[a], I[a], oT, iT); cap(oT, iT, dir); }
                    else { lip(oT, iT, O[b], I[b]); cap(oT, iT, dir.multiplyScalar(-1)); }
                }
                // đường hở (hộp lối ra, đầu đường rắn): bịt 2 đầu gờ, không thì nhìn nghiêng chỉ thấy cạnh thành bên như 1 sợi dây mảnh
                // + phần thân dưới (-depth..0) nhô ra 1 chút che cạnh thành bên lộ ra ở mặt trước
                const endCap = (o: Vec3, i: Vec3, dir: Vec3) => {
                    cap(o, i, dir);
                    const e = dir.clone().multiplyScalar(0.002), o2 = o.clone().add(e), i2 = i.clone().add(e);
                    quad(up(o2, -depth), up(i2, -depth), i2, o2, this.roadColor, UPN);
                };
                if (!closed) {
                    if (keep[0]) endCap(O[0], I[0], new Vec3(pts[0].x - pts[1].x, pts[0].y - pts[1].y, 0).normalize());
                    if (keep[n - 1]) endCap(O[n - 1], I[n - 1], new Vec3(pts[n - 1].x - pts[n - 2].x, pts[n - 1].y - pts[n - 2].y, 0).normalize());
                }
            }
        }
        // mặt trước hộp lối ra (chạm Pavement)
        for (const Lr of chuteLayers) {
            const a = Lr.pts[Lr.pts.length - 2], b = Lr.pts[Lr.pts.length - 1];
            const f = new Vec3(b.x - a.x, b.y - a.y, 0).normalize(), s = new Vec3(-f.y, f.x, 0).multiplyScalar(Lr.w / 2);
            const l = b.clone().add(s), rr = b.clone().subtract(s);
            // cùng màu + cùng độ sáng với lòng đường -> không thành 1 vạch sáng chạy ngang dưới các hộp
            quad(up(l, -depth), up(rr, -depth), rr, l, this.roadColor, UPN);
        }
        this.applyMesh(positions, normals, colors, indices);
    }

    /** SnakeLoop: quãng đường d (có thể vượt quá cuối) quy về trong vòng khép kín; Spiral: giữ nguyên */
    wrapDistance(d: number) {
        if (this.shape != RingShape.SnakeLoop || this.loopLength <= 0 || d < this.loopStart) return d;
        return this.loopStart + (d - this.loopStart) % this.loopLength;
    }

    /** SnakeLoop: các lối ra theo thứ tự node con của Exit Points (lối ra k ↔ slot k). Spiral: rỗng. */
    getExits(): RingExit[] {
        this.init();
        return this.exits.slice();
    }

    /** Tiếp tuyến tại b của đường tròn qua a, b, c (thẳng hàng -> hướng a->c), cùng chiều a->c. */
    private static circleTangent(a: Vec3, b: Vec3, c: Vec3, at: Vec3) {
        const ax = a.x, ay = a.y, bx = b.x, by = b.y, cx = c.x, cy = c.y;
        const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
        const dir = new Vec3(c.x - a.x, c.y - a.y, 0);
        const span = Math.max(1e-6, dir.length());
        // gần thẳng hàng (bán kính rất lớn so với khoảng cách) -> coi như đường thẳng
        if (Math.abs(d) < 1e-6 * span * span) return dir.normalize();
        const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
        const ox = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
        const oy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
        if (Math.hypot(ax - ox, ay - oy) > 200 * span) return dir.normalize();
        const t = new Vec3(-(at.y - oy), at.x - ox, 0).normalize();
        return Vec3.dot(t, dir) < 0 ? t.multiplyScalar(-1) : t;
    }

    /**
     * Đường cong khép kín đi qua các point, mượt nhất có thể:
     * - Tiếp tuyến mỗi point lấy từ đường tròn qua point đó + 2 point lân cận; ở chỗ đoạn thẳng nối cung tròn thì lấy
     *   đúng hướng đoạn thẳng -> point nằm trên cùng 1 cung tròn ra đúng cung, nằm trên đoạn thẳng ra đúng thẳng,
     *   chỗ nối tiếp xúc đúng (không phình, không gãy). Đoạn thẳng chỉ cần 2 point ở 2 đầu.
     * - Nối 2 point liên tiếp bằng Bezier bậc 3, tay cầm dài theo góc lệch giữa tiếp tuyến và dây cung
     *   (đúng công thức xấp xỉ cung tròn) -> bán kính cong gần như không đổi trên cung.
     * Lấy mẫu đều theo chiều dài (~spacing). Không lặp mẫu đầu ở cuối.
     */
    static smoothClosed(C: Vec3[], spacing: number): Vec3[] {
        const n = C.length, at = (i: number) => C[((i % n) + n) % n];
        const same = (u: Vec3, v: Vec3) => Vec3.dot(u, v) > 0.99996;   // lệch < ~0.5 độ
        const T = C.map((p, i) => {
            const back = Line3DRing.circleTangent(at(i - 2), at(i - 1), p, p);     // đường tròn qua 2 point phía sau
            const mid = Line3DRing.circleTangent(at(i - 1), p, at(i + 1), p);      // đường tròn qua 2 point 2 bên
            const fwd = Line3DRing.circleTangent(p, at(i + 1), at(i + 2), p);      // đường tròn qua 2 point phía trước
            const chordB = new Vec3(p.x - at(i - 1).x, p.y - at(i - 1).y, 0).normalize();
            const chordF = new Vec3(at(i + 1).x - p.x, at(i + 1).y - p.y, 0).normalize();
            // chỗ nối đoạn thẳng - cung tròn: tiếp tuyến của phía cong trùng hướng phía thẳng -> lấy đúng hướng đó
            if (same(back, fwd)) return back.add(fwd).normalize();
            if (same(back, chordF)) return back;    // hết cung, bắt đầu đoạn thẳng (kể cả đoạn thẳng chỉ có 2 point)
            if (same(fwd, chordB)) return fwd;      // hết đoạn thẳng, bắt đầu cung
            return mid;                             // giữa cung / point tự do
        });
        const out: Vec3[] = [];
        for (let i = 0; i < n; i++) {
            const p0 = C[i], p3 = at(i + 1), t0 = T[i], t1 = T[(i + 1) % n];
            const chord = new Vec3(p3.x - p0.x, p3.y - p0.y, p3.z - p0.z), c = chord.length();
            if (c < 1e-6) continue;
            const u = chord.clone().multiplyScalar(1 / c);
            // tay cầm: cung tròn góc lệch a so với dây cung -> c / (3 cos^2(a / 2))
            const handle = (t: Vec3) => {
                const cos = Math.max(-1, Math.min(1, Vec3.dot(t, u))), a = Math.acos(cos);
                const h = Math.cos(a / 2);
                return c / (3 * Math.max(0.35, h * h));
            };
            const p1 = p0.clone().add(t0.clone().multiplyScalar(handle(t0)));
            const p2 = p3.clone().subtract(t1.clone().multiplyScalar(handle(t1)));
            const m = Math.max(4, Math.ceil(c / Math.max(0.005, spacing)));
            for (let j = 0; j < m; j++) {
                const t = j / m, s = 1 - t;
                const a = s * s * s, b = 3 * s * s * t, d = 3 * s * t * t, e = t * t * t;
                out.push(new Vec3(a * p0.x + b * p1.x + d * p2.x + e * p3.x,
                    a * p0.y + b * p1.y + d * p2.y + e * p3.y, a * p0.z + b * p1.z + d * p2.z + e * p3.z));
            }
        }
        return out;
    }

    private static sidesOf(pts: Vec3[], closed: boolean) {
        const n = pts.length;
        return pts.map((_, i) => {
            const a = pts[closed ? (i - 1 + n) % n : Math.max(0, i - 1)], b = pts[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
            const side = new Vec3(b.y - a.y, a.x - b.x, 0);
            return side.lengthSqr() > 1e-8 ? side.normalize() : new Vec3(1, 0, 0);
        });
    }

    /**
     * Màu vertex đã đổ bóng như mặt của ring: normal (local, đã chuẩn hoá) + cao độ z (local).
     * RingExitRoad dùng lại để đường lối ra cùng màu với tháp.
     */
    shade(c: Color, normal: Vec3, z: number) {
        const light = this.lightDir.clone();
        if (light.lengthSqr() < 1e-6) light.set(0, 0, 1);
        light.normalize();
        const amb = Math.max(0, Math.min(1, this.ambient));
        const lit = Math.max(0, Math.min(1, Vec3.dot(normal, light) / Math.max(0.2, light.z)));
        // đường phẳng (SnakeLoop) thì không tối theo tầng
        const h = this.zRange < 1e-3 ? 1 : Math.max(0, Math.min(1, (z - this.zMin) / this.zRange));
        const shade = (amb + (1 - amb) * lit) * (1 - this.depthShade * (1 - h));
        return [c.r / 255 * shade, c.g / 255 * shade, c.b / 255 * shade, 1];
    }

    /** Mẫu gần point exitFromPoint/exitToPoint nhất -> khoảng không có tường ngoài. */
    private findExitSamples(): number[] {
        const nodes = this.pointNodes?.children;
        if (this.shape != RingShape.Spiral || !nodes || this.exitFromPoint < 0 || this.exitToPoint < 0) return null;
        // Một số scene giữ tên point theo số thứ tự cũ nên tên và child index có thể lệch nhau.
        // Ưu tiên tìm theo tên hiển thị trong Hierarchy (VD 38 → 40), rồi mới fallback về index.
        const nodeAt = (key: number) => nodes.find(n => Number(n.name) === key) || nodes[key];
        const a = nodeAt(this.exitFromPoint), b = nodeAt(this.exitToPoint);
        if (!a || !b || this.samples.length < 2) return null;
        const nearest = (n: Node) => {
            const p = this.node.inverseTransformPoint(new Vec3(), n.worldPosition);
            let best = 0, bestD = Infinity;
            this.samples.forEach((s, i) => { const d = Vec3.squaredDistance(s, p); if (d < bestD) { bestD = d; best = i; } });
            return best;
        };
        const i0 = nearest(a), i1 = nearest(b);
        return i0 == i1 ? null : [Math.min(i0, i1), Math.max(i0, i1)];
    }

    /** Quãng đường (tính từ đầu vào) của 2 đầu lối ra, null = không có lối ra. */
    getExitRange(): number[] {
        this.init();
        return this.exitSamples ? this.exitSamples.map(i => this.distances[i]) : null;
    }

    /**
     * Vị trí local trên mặt đường + hướng đi + hướng ngang (local, đã chuẩn hoá).
     * out: ghi vào object có sẵn thay vì tạo Vec3 mới (Game gọi cho mọi người mỗi frame -> đỡ rác cho GC).
     */
    getLocalPose(distance: number, out?: { pos: Vec3, tangent: Vec3, side: Vec3 }) {
        this.init();
        const r = out ?? { pos: new Vec3(), tangent: new Vec3(), side: new Vec3() };
        if (this.samples.length < 2) {
            r.pos.set(0, 0, 0); r.tangent.set(1, 0, 0); r.side.set(0, 1, 0);
            return r;
        }
        distance = Math.max(0, Math.min(this.totalLength, distance));
        let lo = 1, hi = this.distances.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (this.distances[mid] < distance) lo = mid + 1; else hi = mid; }
        const t = (distance - this.distances[lo - 1]) / Math.max(1e-8, this.distances[lo] - this.distances[lo - 1]);
        Vec3.lerp(r.pos, this.samples[lo - 1], this.samples[lo], t);
        r.pos.z += 0.012;
        Vec3.subtract(r.tangent, this.samples[lo], this.samples[lo - 1]).normalize();
        this.sideAt(lo, r.side);
        return r;
    }

    /** Rải đều các point theo chiều dài đường xoắn ốc. */
    private syncPoints(controls: Vec3[]) {
        const nodes = this.pointNodes?.children;
        if (!nodes?.length || controls.length < 2) return;
        const lengths = [0];
        for (let i = 1; i < controls.length; i++) lengths.push(lengths[i - 1] + Vec3.distance(controls[i - 1], controls[i]));
        const total = lengths[lengths.length - 1];
        let k = 1;
        nodes.forEach((n, i) => {
            const d = nodes.length === 1 ? 0 : total * i / (nodes.length - 1);
            while (k < lengths.length - 1 && lengths[k] < d) k++;
            const t = (d - lengths[k - 1]) / Math.max(1e-8, lengths[k] - lengths[k - 1]);
            const local = Vec3.lerp(new Vec3(), controls[k - 1], controls[k], Math.min(1, t));
            n.setWorldPosition(Vec3.transformMat4(local, local, this.node.worldMatrix));
        });
    }

    private sideAt(i: number, out = new Vec3()) {
        const a = this.samples[Math.max(0, i - 1)], b = this.samples[Math.min(this.samples.length - 1, i + 1)];
        out.set(b.y - a.y, a.x - b.x, 0);
        return out.lengthSqr() > 1e-8 ? out.normalize() : out.set(1, 0, 0);
    }

    /** Quãng đường tính từ đầu vào. Trả bản sao, không làm thay đổi cache spline. */
    getPoseAtDistance(distance: number): RingPose {
        this.init();
        if (this.samples.length < 2) return { pos: this.node.worldPosition.clone(), tangent: new Vec3(1, 0, 0), up: new Vec3(0, 0, 1) };
        distance = Math.max(0, Math.min(this.totalLength, distance));
        let lo = 1, hi = this.distances.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (this.distances[mid] < distance) lo = mid + 1; else hi = mid; }
        const i = lo;
        const t = (distance - this.distances[i - 1]) / Math.max(1e-8, this.distances[i] - this.distances[i - 1]);
        const pos = Vec3.lerp(new Vec3(), this.samples[i - 1], this.samples[i], t);
        pos.z += 0.012;
        const tangent = this.samples[i].clone().subtract(this.samples[i - 1]).normalize();
        const up = new Vec3(0, 0, 1);
        Vec3.transformQuat(tangent, tangent, this.node.worldRotation);
        Vec3.transformQuat(up, up, this.node.worldRotation);
        Vec3.transformMat4(pos, pos, this.node.worldMatrix);
        return { pos, tangent, up };
    }

    getPositionByRatio(ratio: number) {
        this.init();
        return { pos: this.getPoseAtDistance(Math.max(0, Math.min(1, ratio)) * this.totalLength).pos };
    }

    onDestroy() {
        if (this.meshRenderer?.isValid && this.meshRenderer.mesh === this.mesh) this.meshRenderer.mesh = null;
        this.mesh?.destroy();
        this.material?.destroy();
    }
}
