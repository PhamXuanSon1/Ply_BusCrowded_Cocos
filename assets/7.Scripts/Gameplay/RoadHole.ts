import { _decorator, CCInteger, Color, Component, Material, Mesh, MeshRenderer, utils } from 'cc';
const { ccclass, property, executeInEditMode } = _decorator;

/**
 * Hố sụt ở cuối đường (map HoleLine): mesh sinh bằng code + vertex color, không dùng ảnh nên không tăng dung lượng build.
 * Nằm phẳng trên mặt XY của node: vành đá nứt lởm chởm -> vách hố tối dần -> đáy đen.
 */
@ccclass('RoadHole')
@executeInEditMode(true)
export class RoadHole extends Component {
    @property({ min: 0.1, tooltip: 'Bán kính ngang của miệng hố (local).' }) radiusX = 1.2;
    @property({ min: 0.1, tooltip: 'Bán kính dọc của miệng hố (local).' }) radiusY = 0.8;
    @property({ range: [0, 0.6, 0.01], slide: true, tooltip: 'Độ lởm chởm của vành đá.' }) jagged = 0.22;
    @property({ type: CCInteger, min: 8, max: 60, tooltip: 'Số mảnh đá quanh miệng hố.' }) pieces = 22;
    @property({ type: CCInteger, tooltip: 'Đổi số để ra hình vành đá khác.' }) seed = 7;
    @property(Color) rockColor = new Color(176, 176, 190, 255);
    @property(Color) wallColor = new Color(78, 74, 88, 255);
    @property(MeshRenderer) meshRenderer: MeshRenderer = null;

    private mesh: Mesh = null;
    private material: Material = null;
    private signature = '';

    onEnable() { this.signature = ''; }

    lateUpdate() {
        const sig = JSON.stringify([this.radiusX, this.radiusY, this.jagged, this.pieces, this.seed, this.rockColor, this.wallColor]);
        if (sig === this.signature) return;
        this.signature = sig;
        this.rebuild();
    }

    rebuild() {
        if (!this.meshRenderer) return;
        let seed = this.seed * 9301 + 49297;
        const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
        const n = Math.max(8, Math.min(60, Math.round(this.pieces)));
        const positions: number[] = [], normals: number[] = [], colors: number[] = [], indices: number[] = [];
        const quad = (pts: number[][], c: Color, k: number) => {
            const base = positions.length / 3;
            for (const p of pts) {
                positions.push(p[0], p[1], p[2]);
                normals.push(0, 0, 1);
                colors.push(Math.min(1, c.r / 255 * k), Math.min(1, c.g / 255 * k), Math.min(1, c.b / 255 * k), 1);
            }
            indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
        };
        const at = (a: number, r: number, z: number) => [Math.cos(a) * r * this.radiusX, Math.sin(a) * r * this.radiusY, z];

        // đáy đen, rộng hơn vách trong cùng để không hở
        const black = new Color(10, 9, 13, 255);
        for (let i = 0; i < 24; i++) {
            const a = i / 24 * Math.PI * 2, b = (i + 1) / 24 * Math.PI * 2;
            quad([[0, 0, 0], at(a, 0.9, 0), at(b, 0.9, 0), [0, 0, 0]], black, 1);
        }
        // 3 lớp từ trong ra ngoài: vách sâu, vách gần miệng, vành đá. Lớp ngoài nổi cao hơn 1 chút để không bị z-fighting.
        const layers = [
            { r0: 0.62, r1: 0.84, z: 0.004, c: this.wallColor, k: 0.45 },
            { r0: 0.76, r1: 0.96, z: 0.008, c: this.wallColor, k: 0.95 },
            { r0: 0.9, r1: 1.08, z: 0.012, c: this.rockColor, k: 1 },
        ];
        for (const L of layers) {
            const step = Math.PI * 2 / n, shift = rnd() * step;
            const inner = Array.from({ length: n }, () => L.r0 - rnd() * this.jagged * 0.6);
            const outer = Array.from({ length: n }, () => L.r1 + rnd() * this.jagged * 0.6);
            for (let i = 0; i < n; i++) {
                const j = (i + 1) % n, a = shift + i * step, b = a + step;
                // camera nhìn từ phía dưới màn hình: vách phía trên (y > 0) thấy rõ nên sáng hơn, phía dưới khuất nên tối
                const light = 0.82 + 0.22 * Math.sin((a + b) / 2) + (rnd() - 0.5) * 0.22;
                quad([at(a, inner[i], L.z), at(a, outer[i], L.z), at(b, outer[j], L.z), at(b, inner[j], L.z)], L.c, L.k * light);
            }
        }

        const mesh = utils.MeshUtils.createMesh({ positions, normals, colors, indices });
        if (!this.material) {
            this.material = new Material();
            const opaque = { rasterizerState: { cullMode: 0 }, depthStencilState: { depthTest: true, depthWrite: true } };
            this.material.initialize({ effectName: 'builtin-unlit', defines: { USE_VERTEX_COLOR: true }, states: [opaque, {}, opaque] });
        }
        this.meshRenderer.setSharedMaterial(this.material, 0);
        this.meshRenderer.mesh = mesh;
        this.mesh?.destroy();
        this.mesh = mesh;
    }

    onDestroy() {
        if (this.meshRenderer?.isValid && this.meshRenderer.mesh === this.mesh) this.meshRenderer.mesh = null;
        this.mesh?.destroy();
        this.material?.destroy();
    }
}
