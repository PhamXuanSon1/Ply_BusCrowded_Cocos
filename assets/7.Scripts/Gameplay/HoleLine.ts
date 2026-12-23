import { tween, v3, Vec3 } from 'cc';
import type { Game, RingRow } from './Game';
import type { Bus } from './Bus';
import { Anim, type Human } from './Human';
import { HolePath2D, HoleRoute, type RunPath } from './HoleRoute';
import Ulis, { nearestAngle } from '../Misc/Ulis';

// xe đang gọi khách: lối đang dùng, lúc được lấy row kế tiếp, bắt đầu phải chờ từ lúc nào (-1 = không chờ)
interface Boarding { lane: number, next: number, since: number }

// 1 nhóm (người của 1 row) đang chạy ra xe: vị trí từng người ở từng nhịp TICK, tính sẵn lúc rời hàng
interface Runners { bus: Bus, first: number, pos: Float32Array[] }

// Luật hàng người của map HoleLine (đường hở, cuối đường là hố, kiểu Zuma):
// - Cả hàng đứng sát nhau, tiến liên tục từ đầu vào (0) tới hố (cuối đường), người mới sinh nối vào đuôi.
// - Xe đỗ trong slot lấy người cùng màu ở BẤT KỲ chỗ nào trên đường, ưu tiên row gần hố nhất.
// - Row bị lấy đi để lại khoảng trống -> phần hàng phía trước (gần hố hơn) bị kéo lùi về cho khít đuôi.
// - Row đầu hàng chạm hố = thua.
// Thông số nằm trong GameMap (nhóm "Đường xuống hố"). Game tạo 1 HoleLine khi map có kind = HoleLine.
export class HoleLine {
    // row theo thứ tự từ đầu hàng (gần hố) tới đuôi (gần đầu vào)
    // gaps = lúc mất từng row phía sau mà chỗ trống chưa khép xong
    rows: { row: RingRow, d: number, gaps: number[] }[] = [];
    private time = 0;
    private tail = 0;   // vị trí chuẩn của row cuối hàng
    private routes: HoleRoute[] = [];
    private boarding: Map<Bus, Boarding> = new Map();
    private runners: Runners[] = [];
    private static readonly TICK = 0.05;
    private taking: RunPath = null;  // đường chạy của row đang được xe lấy
    private pose = { pos: v3(), tangent: v3(), side: v3() };

    constructor(private g: Game) {}

    private get map() { return this.g.map; }
    private get road() { return this.g.holePath ?? this.g.line3DRing; }
    private get spacing() { return Math.max(0.05, this.g.ringRowSpacing); }
    // quãng đường mà row đầu tới đó là rơi xuống hố
    get holeAt() { return this.road.totalLength - this.map.holeRadius; }

    // khối dẫn đầu ra 1 lần, đủ số ghế xe màu đó
    private leadRows = 0;

    init() {
        const g = this.g;
        this.rows = [];
        this.boarding.clear();
        this.runners = [];
        this.routes = HoleRoute.lanes(this.road, this.road.width, this.map.holeRunGap, this.map.holeRunLanes, this.map.holeRunLaneGap);
        g.exactSpawned = {};
        g.exactQuota = {};
        g.finishedKey = '';
        g.resetSpawnSequence();
        this.leadRows = this.map.holeLeadColor >= 0 ? g.exactQuotaOf(this.map.holeLeadColor) : 0;

        // đổ sẵn hàng: đầu hàng ở holeStart, lùi dần về đầu vào
        for(let d = this.road.totalLength * this.map.holeStart; d >= 0; d -= this.spacing) {
            if(!this.addRow(d)) break;
            this.tail = d;
        }
        this.layout(0);
    }

    // thêm 1 row vào đuôi hàng
    private addRow(d: number): boolean {
        const g = this.g;
        let lead = this.map.holeLeadColor;
        let color = (g.exactSpawned[lead] ?? 0) < this.leadRows ? lead : g.nextRowColor();
        // mỗi màu chỉ ra đúng tổng số ghế của các xe màu đó (Game.isExact): đủ rồi thì ngừng, không ra thừa người
        if(color === undefined || g.exactLeft(color) <= 0) return false;
        g.exactSpawned[color] = (g.exactSpawned[color] ?? 0) + 1;
        let row = g.makeRingRow(color, 0);
        this.syncRun(row);
        this.rows.push({ row, d, gaps: [] });
        return true;
    }

    // row mới chạy cùng nhịp chân với row ngay phía trước (không thì mỗi row bước 1 nhịp khác nhau)
    private syncRun(row: RingRow) {
        row.humans.forEach(h => {
            let st = h.anim?.getState(Anim.Run);
            if(st) st.speed = h.runSpeed;
        });
        let ref = this.rows[this.rows.length - 1]?.row.humans[0]?.anim?.getState(Anim.Run);
        if(!ref?.isPlaying) return;
        row.humans.forEach(h => {
            let st = h.anim?.getState(Anim.Run);
            if(!st?.isPlaying) return;
            st.setTime(ref.time);
            // setTime làm state đứng 1 khung ở lần update kế tiếp -> trễ 1 khung so với row trước, bỏ qua khung chờ đó
            (st as any)._currentFramePlayed = (ref as any)._currentFramePlayed;
        });
    }

    update(dt: number) {
        const g = this.g, map = this.map;
        if(!g.ringContainer?.isValid) return;
        this.time += dt;
        if(dt > 0 && !g.lose) {
            dt = Math.min(dt, 0.1); // tab bị treo rồi quay lại: không nhảy 1 phát xuống hố
            this.board();
            this.advance(dt);
            let head = this.rows[0];
            if(head && head.d >= this.holeAt) {
                // đã hết lượt bấm (sang store / thắng) thì đứng chờ ở mép hố chứ không tính thua
                if(!g.canLose()) return this.layout(dt);
                this.layout(dt);
                this.stop();
                g.failGame(500);
                return;
            }
        }
        this.layout(dt);
    }

    private advance(dt: number) {
        const map = this.map, sp = this.spacing, rows = this.rows;
        // đuôi hàng: chạy đều; hàng gần cạn (đầu hàng lùi quá holeRefill) thì chạy nhanh để lấp đường
        let head = rows.length ? rows[0].d : 0;
        let rush = head < this.road.totalLength * map.holeRefill - sp;
        // đã ra đủ người cho mọi xe: không còn ai để bù, hàng cứ đi tốc độ thường
        if(rush) rush = this.g.levelColors().some(c => this.g.exactLeft(c) > 0);
        let v = rush ? map.holeRushSpeed : map.ringSpeed;
        if(!this.g.canLose() && head >= this.holeAt - sp) v = 0;

        let tail = rows.length ? this.tail + v * dt : sp;
        // sinh row mới nối vào sau đuôi
        let added = 0;
        while(tail >= sp && added < 20) {
            if(!this.addRow(tail - sp)) break;
            tail -= sp;
            added++;
        }
        // từ đuôi lên đầu: chỗ đúng (slot) của mỗi row = nối khít từ đuôi, cộng phần chưa khép xong của các row vừa mất phía sau.
        // Mỗi chỗ trống bắt đầu khép ngay lúc row rời đi và khép xong trong holePullTime giây (êm ở 2 đầu).
        // Phải nhanh hơn hẳn ringSpeed thì mới thấy đầu hàng lùi, chậm thì trông như đứng chờ phía sau tiến lên
        this.tail = tail;
        const time = Math.max(0.01, map.holePullTime);
        let slot = tail;
        for(let k = rows.length - 1; k >= 0; k--, slot += sp) {
            let r = rows[k], extra = 0;
            r.gaps = r.gaps.filter(t => this.time - t < time);
            r.gaps.forEach(t => { let left = 1 - (this.time - t) / time; extra += sp * left * left * (3 - 2 * left); });
            r.d = slot + extra;
        }
    }

    // row đã qua đoạn đuôi và cả row nằm trong màn hình
    private isReady(r: { row: RingRow, d: number }): boolean {
        return r.d >= this.map.holeEnter && r.row.humans.every(h => this.g.isOnScreen(h.node.worldPosition));
    }

    // xe đang đỗ trong slot, còn thiếu khách
    private waitingBuses(): Bus[] {
        return this.g.slots.map(s => s.bus as Bus)
            .filter(b => b?.isValid && !b.moving && b.remain > 0 && !this.g.isGroupBus(b));
    }

    // xe đang đỗ lấy người: lần lượt từng row. Row chỉ rời hàng khi cả quãng chạy không chạm người nào đang chạy:
    // - không chạm ai -> dùng chung lối (ưu tiên lối xe đang dùng, rồi lối 0 sát mép đường, 1, 2...)
    // - chạm màu khác -> thử lối kế tiếp; mọi lối đều chạm thì chờ, quá holeRunWait giây thì chọn lối chạm ít nhất
    // - chỉ chạm nhóm trước của chính xe đó -> chờ nhóm đó chạy qua
    private board() {
        const g = this.g, root = g.ringContainer.parent, now = this.time;
        this.runners = this.runners.filter(r => (r.first + r.pos.length) * HoleLine.TICK > now);
        this.boarding.forEach((_, bus) => { if(!bus?.isValid || bus.remain <= 0) this.boarding.delete(bus); });
        let waiting = this.waitingBuses();
        waiting.forEach(bus => {
            // nhiều xe cùng màu: dồn khách cho xe còn thiếu ít nhất -> xe đó đầy sớm, trống slot sớm
            if(bus.remain <= 0 || waiting.some(b => b != bus && b.color == bus.color && b.remain > 0 && b.remain < bus.remain)) return;
            if(waiting.find(b => b.color == bus.color && b.remain == bus.remain) != bus) return;
            let info = this.boarding.get(bus);
            if(info && info.next > now) return;
            let i = this.rows.findIndex(r => r.row.color == bus.color);
            // row nào vào tới là lấy row đó luôn, không chờ cả khối cùng màu
            if(i < 0 || !this.isReady(this.rows[i])) return;
            let row = this.rows[i].row;
            let take = row.humans.slice(0, Math.min(bus.remain, row.humans.length));
            if(!info) this.boarding.set(bus, info = { lane: -1, next: 0, since: -1 });

            let from = this.road.getLocalPose(this.rows[i].d).pos, gate = this.gate(bus);
            let starts = take.map(h => root.inverseTransformPoint(v3(), h.node.worldPosition));
            let plan = this.choose(bus, info, from, starts, gate);
            if(!plan) { info.next = now + HoleLine.TICK; return; }
            this.taking = plan.path;
            if(plan.run) this.runners.push(plan.run);
            info.lane = plan.lane;
            info.since = -1;
            info.next = now + this.map.holeBoardGap;

            bus.remain -= take.length;
            take.forEach(h => {
                g.boardFromRing(h, bus);
            });
            if(!row.humans.length) {
                row.slotIndex = -1;
                this.rows.splice(i, 1);
                // mất row cuối hàng thì phía sau không có ai để khép vào: row trước nó thành row cuối, đứng nguyên chỗ
                if(i == this.rows.length) this.tail += this.spacing;
                else for(let k = 0; k < i; k++) this.rows[k].gaps.push(now);
            }
        });
    }

    // chọn lối cho 1 row, null = chưa đi được, chờ
    private choose(bus: Bus, info: Boarding, from: Vec3, starts: Vec3[], gate: Vec3): { lane: number, path: RunPath, run: Runners } {
        let order = this.routes.map((_, k) => k);
        if(info.lane >= 0) order = [info.lane].concat(order.filter(k => k != info.lane));
        let best: { lane: number, path: RunPath, run: Runners } = null, bestHits = Infinity, found = false;
        for(const lane of order) {
            let path = this.routes[lane].find(from, gate);
            if(!path) continue;
            found = true;
            let run = this.simulate(bus, starts, path.pts);
            let hit = this.hits(run);
            if(!hit.own && !hit.other) return { lane, path, run };
            // lối này chỉ vướng nhóm trước của chính xe -> chờ, không tách 1 màu ra 2 lối
            if(!hit.other) return null;
            if(!hit.own && hit.other < bestHits) { bestHits = hit.other; best = { lane, path, run }; }
        }
        if(!found) return { lane: 0, path: null, run: null };
        if(info.since < 0) info.since = this.time;
        return this.time - info.since >= this.map.holeRunWait ? best : null;
    }

    // vị trí từng người của nhóm ở mỗi TICK nếu rời hàng ngay lúc này (cùng cách chạy với runToBus)
    private simulate(bus: Bus, starts: Vec3[], pts: Vec3[]): Runners {
        const T = HoleLine.TICK, v = this.runSpeed(), n = starts.length;
        let dis = [0];
        for(let i = 1; i < pts.length; i++) dis.push(dis[i - 1] + Vec3.distance(pts[i - 1], pts[i]));
        let total = dis[dis.length - 1], lead = starts.map(s => Vec3.distance(s, pts[0]));
        let first = Math.ceil(this.time / T), last = Math.floor((this.time + (Math.max(...lead) + total) / v) / T);
        let pos: Float32Array[] = [], at = starts.map(() => 1);
        for(let t = first; t <= last; t++) {
            let p = new Float32Array(n * 2).fill(NaN);   // NaN = đã tới cửa xe
            for(let j = 0; j < n; j++) {
                let d = (t * T - this.time) * v, a = starts[j], b = pts[0], r = d / Math.max(1e-6, lead[j]);
                if(d > lead[j]) {
                    d -= lead[j];
                    if(d > total) continue;
                    while(at[j] < pts.length - 1 && dis[at[j]] < d) at[j]++;
                    a = pts[at[j] - 1]; b = pts[at[j]];
                    r = (d - dis[at[j] - 1]) / Math.max(1e-6, dis[at[j]] - dis[at[j] - 1]);
                }
                p[j * 2] = a.x + (b.x - a.x) * r;
                p[j * 2 + 1] = a.y + (b.y - a.y) * r;
            }
            pos.push(p);
        }
        return { bus, first, pos };
    }

    // đếm số lần chạm người đang chạy: own = cùng xe, other = xe khác
    private hits(run: Runners): { own: number, other: number } {
        // nhỏ hơn khoảng cách 2 người cạnh nhau trong row và 2 lối cạnh nhau -> đi sát nhau không tính là chạm
        const touch = Math.min(this.g.ringLaneGap, this.map.holeRunLaneGap) * 0.85, t2 = touch * touch;
        let res = { own: 0, other: 0 };
        this.runners.forEach(o => {
            let a = Math.max(run.first, o.first), b = Math.min(run.first + run.pos.length, o.first + o.pos.length), n = 0;
            for(let t = a; t < b; t++) {
                let p = run.pos[t - run.first], q = o.pos[t - o.first];
                for(let i = 0; i < p.length; i += 2) for(let j = 0; j < q.length; j += 2) {
                    let dx = p[i] - q[j], dy = p[i + 1] - q[j + 1];
                    if(dx * dx + dy * dy < t2) n++;
                }
            }
            if(o.bus == run.bus) res.own += n; else res.other += n;
        });
        return res;
    }

    // tốc độ người chạy ra xe, đơn vị local của node gốc map / giây (thời gian = quãng đường / 10 * humanSpeed ở node chứa người)
    private runSpeed() {
        const g = this.g;
        return 10 / Math.max(0.01, g.humanSpeed) * g.getMovingHumanRoot().worldScale.x / g.ringContainer.parent.worldScale.x;
    }

    // điểm ngay phía trên cửa xe, local của node gốc map
    private gate(bus: Bus): Vec3 {
        const g = this.g, space = g.getMovingHumanRoot();
        let p = space.inverseTransformPoint(v3(), Ulis.getWpos(bus.p0, bus.node));
        p.y += bus.dis * 3.1;
        p = g.ringContainer.parent.inverseTransformPoint(v3(), Ulis.getWpos(p, space));
        // cổng xe cao hơn cạnh dưới của đường thì chạy ngang ngoài mép đường chứ không leo ngược lên mặt đường
        let low = this.routes.reduce((m, r) => Math.min(m, r.low), Infinity);
        p.y = Math.min(p.y, low);
        p.z = HolePath2D.LIFT;
        return p;
    }

    // người vừa rời hàng chạy men theo mép đường tới phía trên xe rồi vào cửa. false = không có đường, dùng cách chạy thẳng cũ
    runToBus(h: Human, bus: Bus): boolean {
        const g = this.g, root = g.ringContainer?.parent, space = h.node.parent;
        if(!this.taking || !root) return false;

        let pts = [h.node.position.clone()].concat(this.taking.pts.map(p => space.inverseTransformPoint(v3(), Vec3.transformMat4(v3(), p, root.worldMatrix))));
        let dis = [0];
        for(let i = 1; i < pts.length; i++) dis.push(dis[i - 1] + Vec3.distance(pts[i - 1], pts[i]));
        let total = dis[dis.length - 1], k = 1, pos = v3(), angle = h.node.eulerAngles.z, last = 0;
        // 1 tween cho cả đường (nhiều tween nối nhau thì mỗi đoạn mất phần lẻ của khung hình -> chạy chậm, giật)
        h.pTween = tween(h.node).to(total / 10 * g.humanSpeed, {}, { onUpdate: (_, r) => {
            if(!h.isValid) return;
            let d = total * r;
            while(k < pts.length - 1 && dis[k] < d) k++;
            Vec3.lerp(pos, pts[k - 1], pts[k], Math.min(1, (d - dis[k - 1]) / Math.max(1e-6, dis[k] - dis[k - 1])));
            h.node.setPosition(pos);
            // quay người dần theo hướng chạy
            let want = nearestAngle(Math.atan2(pts[k].y - pts[k - 1].y, pts[k].x - pts[k - 1].x) * 180 / Math.PI - 90, angle);
            angle += (want - angle) * Math.min(1, (d - last) / 0.25);
            last = d;
            h.node.setRotationFromEuler(0, 0, angle);
        } }).call(() => g.onLastPoint(h, bus)).start();
        return true;
    }

    // đặt người của mọi row theo quãng đường
    layout(dt: number) {
        const g = this.g, n = g.humanPerRow, k = g.ringScale, p = this.pose;
        this.rows.forEach(({ row, d }) => {
            this.road.getLocalPose(d, p);
            let angle = Math.atan2(p.tangent.y, p.tangent.x) * 180 / Math.PI - 90;
            row.humans.forEach((h, j) => {
                if(!h.isValid) return;
                let off = (row.lanes[j] - (n - 1) / 2) * g.ringLaneGap;
                h.node.setPosition((p.pos.x + p.side.x * off) / k, (p.pos.y + p.side.y * off) / k, (p.pos.z + p.side.z * off) / k);
                h.node.setRotationFromEuler(0, 0, angle);
                let hs = g.humanBaseScale.get(h) ?? h.node.scale.x;
                h.node.setScale(hs, hs, hs);
                if(dt <= 0) h.spin();
            });
        });
    }

    // chạm hố: cả hàng dừng lại tại chỗ (không rơi, không thu nhỏ)
    private stop() {
        this.humans().forEach(h => h.isValid && h.setMoving(false));
    }

    humans(): Human[] {
        return this.rows.reduce((a, r) => a.concat(r.row.humans), [] as Human[]);
    }
}
