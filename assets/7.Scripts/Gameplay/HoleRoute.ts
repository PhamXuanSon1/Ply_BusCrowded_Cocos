import { CCObject, Color, Graphics, Node, v3, Vec3 } from 'cc';
import type { Line2D } from '../../Misc/Line2D/Line2D';

interface Pose { pos: Vec3, tangent: Vec3, side: Vec3 }
interface Road { totalLength: number, getLocalPose(d: number, out?: Pose): Pose }

// Đường đi lấy từ Line2D, đổi sang local của node chứa người (cùng cách gọi với Line3DRing: totalLength + getLocalPose)
export class HolePath2D {
    // chân người cao hơn mặt đường 1 chút để không bị mặt đường che (depth test)
    static readonly LIFT = 0.03;
    totalLength = 0;
    /** bề rộng đường, đơn vị local của space */
    width = 0;
    private pts: Vec3[] = [];
    private dirs: Vec3[] = [];
    private dis: number[] = [];

    constructor(private line: Line2D, private space: Node) {
        line.init();
        this.sample();
    }

    sample() {
        // lposes = local của Graphics nên vẫn đúng khi node Gameplay bị nghiêng sau lúc Line2D dựng đường
        let g = this.line.graphics[0].node;
        this.width = this.line.strokeWidth * g.worldScale.x / this.space.worldScale.x;
        this.pts = [];
        this.line.lposes.forEach(p => {
            let q = this.space.inverseTransformPoint(v3(), Vec3.transformMat4(v3(), p, g.worldMatrix));
            q.z = HolePath2D.LIFT;
            let last = this.pts[this.pts.length - 1];
            if(!last || Vec3.distance(last, q) > 1e-4) this.pts.push(q);
        });
        this.dis = [0];
        for(let i = 1; i < this.pts.length; i++) this.dis.push(this.dis[i - 1] + Vec3.distance(this.pts[i - 1], this.pts[i]));
        this.dirs = this.pts.map((_, i) => {
            let a = this.pts[Math.max(0, i - 1)], b = this.pts[Math.min(this.pts.length - 1, i + 1)];
            return Vec3.subtract(v3(), b, a).normalize();
        });
        this.totalLength = this.dis[this.dis.length - 1] ?? 0;
    }

    getLocalPose(d: number, out: Pose = { pos: v3(), tangent: v3(), side: v3() }): Pose {
        d = Math.max(0, Math.min(this.totalLength, d));
        // tìm đoạn chứa d
        let lo = 0, hi = this.dis.length - 1;
        while(hi - lo > 1) {
            let mid = (lo + hi) >> 1;
            if(this.dis[mid] <= d) lo = mid; else hi = mid;
        }
        let t = (d - this.dis[lo]) / Math.max(1e-6, this.dis[hi] - this.dis[lo]);
        Vec3.lerp(out.pos, this.pts[lo], this.pts[hi], t);
        Vec3.lerp(out.tangent, this.dirs[lo], this.dirs[hi], t).normalize();
        out.side.set(-out.tangent.y, out.tangent.x, 0);
        return out;
    }
}

export interface RunPath { pts: Vec3[], dir: number, exitDir: number }

// Đường chạy ra xe của map HoleLine: 1 đường men theo MÉP con đường (khe giữa các làn + vòng ngoài), không cắt qua hàng nào.
// Người rời hàng bước ngang ra mép gần nhất, chạy theo mép về phía ngắn hơn tới cạnh dưới của đường rồi mới rẽ xuống xe.
// Toạ độ: local của node gốc map (cùng hệ với road.getLocalPose).
export class HoleRoute {
    private static readonly STEP = 0.1;
    pts: Vec3[] = [];
    /** y thấp nhất (cạnh dưới) */
    low = 0;
    private dis: number[] = [];
    private exits: number[] = [];   // các điểm ở cạnh dưới: phía dưới không còn mặt đường, rẽ xuống xe được
    private mid: Vec3[] = [];       // tim đường
    private downs: Map<string, number[]> = new Map();   // giá rẽ từ từng exit tới 1 cổng xe

    // các lối song song: lối 0 sát mép đường, lối sau ở phía ngoài
    static lanes(road: Road, width: number, gap: number, count: number, laneGap: number): HoleRoute[] {
        count = Math.max(1, Math.floor(count) || 1);
        const off = (k: number) => width / 2 + gap + k * laneGap;
        return Array.from({ length: count }, (_, k) => new HoleRoute(road, off(k), off(count - 1) + 0.15));
    }

    // off = khoảng cách từ tim đường ra đường chạy (nửa bề rộng đường + khe)
    // reach = bước ngang từ tim đường ra tối đa bao xa (xa hơn là phải băng qua làn khác)
    constructor(road: Road, private off: number, private reach: number) {
        // mép nào của đường vòng xuống thấp nhất thì mép đó thông ra chỗ xe đỗ
        let a = this.edge(road, -1), b = this.edge(road, 1);
        let low = (l: Vec3[]) => l.reduce((m, p) => Math.min(m, p.y), Infinity);
        this.pts = low(a) <= low(b) ? a : b;
        this.dis = [0];
        for(let i = 1; i < this.pts.length; i++) this.dis.push(this.dis[i - 1] + Vec3.distance(this.pts[i - 1], this.pts[i]));
        this.low = low(this.pts);
        for(let i = 0, n = Math.ceil(road.totalLength / HoleRoute.STEP); i <= n; i++) this.mid.push(road.getLocalPose(road.totalLength * i / n).pos.clone());
        // cả phần cong 2 đầu cạnh dưới cũng rẽ xuống được, không phải chạy hết khúc cua rồi quay ngược lại
        const w = this.off * 0.95;
        this.pts.forEach((p, i) => {
            if(p.y <= this.low + 1.5 && !this.mid.some(m => m.y < p.y && Math.abs(m.x - p.x) < w)) this.exits.push(i);
        });
    }

    private edge(road: Road, sign: number): Vec3[] {
        const n = Math.max(2, Math.ceil(road.totalLength / HoleRoute.STEP)), near = Math.ceil(this.off * 4 / HoleRoute.STEP);
        let mid: Vec3[] = [], out: Vec3[] = [];
        for(let i = 0; i <= n; i++) {
            let p = road.getLocalPose(road.totalLength * i / n);
            mid.push(p.pos.clone());
            out.push(Vec3.scaleAndAdd(v3(), p.pos, p.side, this.off * sign));
        }
        // phía trong khúc cua gắt, mép bị gập lại đè lên mặt đường -> bỏ các điểm đó
        return out.filter((p, i) => {
            for(let k = Math.max(0, i - near); k <= Math.min(n, i + near); k++) {
                if(Vec3.distance(p, mid[k]) < this.off * 0.95) return false;
            }
            return true;
        });
    }

    // vẽ đường chạy để xem trong editor. g: Graphics của node gizmo, root: node gốc map
    draw(g: Graphics, root: Node, arrows: boolean) {
        const P = this.pts.map(p => g.node.inverseTransformPoint(v3(), Vec3.transformMat4(v3(), p, root.worldMatrix)));
        const line = (from: number, to: number) => {
            for(let i = from; i <= to; i++) i == from ? g.moveTo(P[i].x, P[i].y) : g.lineTo(P[i].x, P[i].y);
            g.stroke();
        };
        if(P.length < 2) return;
        g.lineWidth = 6;
        g.strokeColor = new Color(255, 30, 30);
        line(0, P.length - 1);
        if(!this.exits.length) return;
        // cạnh dưới: đoạn được rẽ xuống xe
        g.strokeColor = new Color(0, 200, 60);
        line(this.exits[0], this.exits[this.exits.length - 1]);
        for(let k = 0; arrows && k < this.exits.length; k += 8) {
            let p = P[this.exits[k]];
            g.moveTo(p.x, p.y); g.lineTo(p.x, p.y - 45);
            g.moveTo(p.x - 13, p.y - 30); g.lineTo(p.x, p.y - 45); g.lineTo(p.x + 13, p.y - 30);
        }
        g.stroke();
    }

    // giá chạy từ mỗi exit xuống cổng xe. Hệ số > 1 -> ưu tiên rẽ gần ngay trên xe. Đường thẳng cắt mặt đường thì bỏ
    private downCost(to: Vec3): number[] {
        let key = to.x.toFixed(2) + ',' + to.y.toFixed(2), res = this.downs.get(key);
        if(res) return res;
        const near = this.mid.filter(m => m.y < this.low + 1.5 + this.off), w = this.off * 0.95, q = v3();
        res = this.exits.map(e => {
            let p = this.pts[e], len = Vec3.distance(p, to), n = Math.ceil(len / 0.2);
            for(let i = 1; i <= n; i++) {
                Vec3.lerp(q, p, to, i / n);
                if(near.some(m => Vec3.distance(m, q) < w)) return Infinity;
            }
            return len * 1.5;
        });
        this.downs.set(key, res);
        return res;
    }

    // from: tim đường tại row đang đứng, to: điểm phía trên xe. Trả về các điểm phải chạy qua (không gồm chỗ đang đứng)
    find(from: Vec3, to: Vec3): RunPath {
        const P = this.pts, D = this.dis;
        const down = this.downCost(to);
        let best = Infinity, from_ = -1, to_ = -1;
        P.forEach((p, i) => {
            let step = Vec3.distance(p, from);
            if(step > this.reach) return;
            this.exits.forEach((e, k) => {
                // hệ số 4: bước gần như vuông góc ra mép, không cắt chéo qua row bên cạnh
                let c = step * 4 + Math.abs(D[e] - D[i]) + down[k];
                if(c < best) { best = c; from_ = i; to_ = e; }
            });
        });
        if(from_ < 0) return null;
        let path: Vec3[] = [], dir = from_ <= to_ ? 1 : -1;
        for(let i = from_; i != to_ + dir; i += dir) path.push(P[i].clone());
        path.push(to.clone());
        // chiều chạy ngang ở cạnh dưới: 1 = sang phải, -1 = sang trái
        let e0 = P[this.exits[0]], e1 = P[this.exits[this.exits.length - 1]];
        return { pts: path, dir, exitDir: dir * Math.sign(e1.x - e0.x) };
    }
}

// Gizmo đường chạy trong editor (node tạm, không lưu vào scene / prefab)
export class HoleRouteGizmo {
    private g: Graphics = null;

    draw(line: Line2D, root: Node, gap: number, count: number, laneGap: number) {
        let path = new HolePath2D(line, root);
        if(path.totalLength <= 0) return;
        if(!this.g?.isValid) {
            let n = new Node('RouteGizmo');
            n._objFlags |= CCObject.Flags.DontSave | CCObject.Flags.HideInHierarchy;
            n.layer = line.node.layer;
            // cạnh Line2D (không nằm trong nó: Line2D vẽ vào mọi Graphics con của mình)
            n.parent = line.node.parent;
            n.setPosition(0, 0, 5);
            this.g = n.addComponent(Graphics);
        }
        this.g.clear();
        HoleRoute.lanes(path, path.width, gap, count, laneGap).forEach((r, k, a) => r.draw(this.g, root, k == a.length - 1));
    }

    clear() {
        if(this.g?.isValid) this.g.node.destroy();
        this.g = null;
    }
}
