import { _decorator, CCInteger, Component, Enum, Node } from 'cc';
import { Line2D } from '../../Misc/Line2D/Line2D';
import { Line3DRing } from '../../Misc/Line2D/Line3DRing';
import { EDITOR_NOT_IN_PREVIEW } from 'cc/env';
import { HoleRouteGizmo } from './HoleRoute';
const { ccclass, property, executeInEditMode } = _decorator;

// Kiểu gameplay của map:
// - Ring3D: người chạy trên đường xoắn ốc Line3DRing, qua lối ra thì lên xe (V37).
// - RingFeeder: ring Line2D khép kín quay vòng, 2 hàng chờ Line2D đổ row vào ô trống của ring,
//   row ở vùng chính diện cùng màu xe trong slot thì lên xe (main / V36).
// - HoleLine: đường hở (Line2D hoặc Line3DRing), cuối đường là hố. Hàng người tiến dần về hố, xe lấy người thì hàng bị kéo lùi, chạm hố là thua (HoleLine.ts).
export enum MapKind { Ring3D, RingFeeder, HoleLine }
Enum(MapKind);

const G_MAP = { name: "Map", id: "map", displayOrder: 1, style: "section" };
const G_RING3D = { name: "Ring xoắn ốc (Ring3D)", id: "ring3d", displayOrder: 2, style: "section" };
const G_HOLE = { name: "Đường xuống hố (HoleLine)", id: "hole", displayOrder: 4, style: "section" };
function isHole(this: GameMap) { return this.kind == MapKind.HoleLine; }
const G_FEEDER = { name: "Ring + 2 hàng chờ (RingFeeder)", id: "feeder", displayOrder: 3, style: "section" };

/**
 * Gắn ở node gốc của mỗi prefab map (5.Prefabs/Map/Map_*.prefab). Giữ tham chiếu tới đường đi trong
 * prefab + các thông số gameplay phụ thuộc hình dạng map, nên đổi map (MapManager) là Game tự dùng
 * đúng đường + thông số của map đó, không phải chỉnh lại Game.
 */
@ccclass('GameMap')
@executeInEditMode(true)
export class GameMap extends Component {
    @property({ group: G_MAP, type: MapKind, tooltip: "Kiểu gameplay của map:\n- Ring3D: người chạy trên Line3DRing (V37).\n- RingFeeder: ring Line2D quay + 2 hàng chờ Line2D (main / V36).\n- HoleLine: hàng người tiến về hố ở cuối đường, chạm hố là thua." })
    kind: MapKind = MapKind.Ring3D;
    @property({ group: G_MAP, tooltip: "Góc nghiêng (độ, quanh trục X) của node Gameplay lúc chạy game." })
    tilt: number = -30;
    @property({ group: G_MAP, tooltip: "Bật: lúc chạy game đặt WCam theo Camera Y / Ortho Height của map này.\nTắt: giữ nguyên WCam trong scene." })
    overrideCamera: boolean = false;
    @property({ group: G_MAP, visible() { return this.overrideCamera; }, tooltip: "Vị trí Y (local) của WCam khi dùng map này." })
    cameraY: number = -1.371;
    @property({ group: G_MAP, visible() { return this.overrideCamera; }, tooltip: "Ortho Height của WCam khi dùng map này." })
    orthoHeight: number = 11;

    // ---- Ring3D ----
    @property({ group: G_RING3D, type: Line3DRing, visible() { return this.kind != MapKind.RingFeeder; }, tooltip: "Đường xoắn ốc (component Line3DRing) mà người chạy vòng.\n- Row đi qua lối ra (exitFromPoint → exitToPoint của Line3DRing) mà cùng màu xe đang đỗ trong slot thì xuống lên xe.\n- Tới cuối đường thì thu nhỏ rồi hiện lại ở đầu vào." })
    line3DRing: Line3DRing = null;
    @property({ group: G_RING3D, type: [Node], visible() { return this.kind != MapKind.RingFeeder; }, tooltip: "Các điểm người đi qua theo thứ tự sau khi rời lối ra của ring, rồi mới đi vào xe.\nĐể trống = đi thẳng từ lối ra tới xe." })
    exitPoints: Node[] = [];
    @property({ group: G_RING3D, visible() { return this.kind != MapKind.RingFeeder; }, tooltip: "Tốc độ chạy của row trên ring (đơn vị local của Line3DRing / giây).\nCũng quyết định nhịp người đi qua lối ra lên xe." })
    ringSpeed: number = 1;
    @property({ group: G_RING3D, visible() { return this.kind != MapKind.RingFeeder; }, tooltip: "Khoảng cách giữa 2 row liên tiếp trên ring (đơn vị local Line3DRing).\nSố ô = chiều dài đường / giá trị này → lớn hơn = ít người hơn, nhẹ hơn (mỗi người là 1 sprite/mesh)." })
    ringRowSpacing: number = 0.45;
    @property({ group: G_RING3D, visible() { return this.kind != MapKind.RingFeeder; }, tooltip: "Khoảng cách ngang giữa 2 người cạnh nhau trong row (đơn vị local Line3DRing).\nĐổi giá trị này thì bề ngang đường Line3DRing cũng đổi theo." })
    ringLaneGap: number = 0.3;
    @property({ group: G_RING3D, range: [0, 1, 0.05], slide: true, visible() { return this.kind != MapKind.RingFeeder; }, tooltip: "Tỉ lệ ô trên ring có sẵn người lúc bắt đầu (0..1).\n1 = kín đường ngay từ đầu; nhỏ hơn thì phần trống được lấp dần ở đầu vào khi ring chạy." })
    ringPrefill: number = 1;
    @property({ group: G_RING3D, visible() { return this.kind != MapKind.RingFeeder; }, tooltip: "Phóng to người trên ring so với người ở node Human (chỗ người đi ra xe).\n1 = cùng cỡ thế giới." })
    ringHumanScale: number = 1.2;
    @property({ group: G_RING3D, visible() { return this.kind == MapKind.Ring3D; }, tooltip: "Quãng đường (local Line3DRing) mà row thu nhỏ dần ở cuối đường và hiện dần ở đầu vào khi quay vòng.\n0 = biến mất / hiện ra tức thì." })
    ringFade: number = 0.6;
    @property({ group: G_RING3D, min: 0, visible() { return this.kind != MapKind.RingFeeder; }, tooltip: "SnakeLoop: độ trộn màu của đám đông.\nMỗi lượt lấy màu như 1 row (humanPerRow người cùng màu) bỏ vào 1 túi ~crowdMix người rồi bốc ngẫu nhiên từng người -> người lẫn lộn màu.\n0 = không trộn (người cùng màu đi liền nhau theo row)." })
    crowdMix: number = 32;
    @property({ group: G_RING3D, range: [0, 1, 0.05], slide: true, visible() { return this.kind != MapKind.RingFeeder; }, tooltip: "SnakeLoop: độ lộn xộn chỗ đứng của từng người (xô lệch trước/sau, trái/phải, quay người).\n0 = đứng thẳng hàng." })
    crowdJitter: number = 1;
    @property({ group: G_RING3D, visible() { return this.kind != MapKind.RingFeeder; }, tooltip: "SnakeLoop: dời cả đám đông xuống dưới màn hình (local -Y của Line3DRing) cho khối người nằm giữa đường.\n- Map nghiêng nên thân người đứng thẳng nhìn như bị đẩy lên trên nửa chiều cao người, chân thì vẫn ở giữa đường.\n- 0 = chân đúng giữa đường; lớn quá thì hàng người dưới cùng giẫm lên gờ." })
    crowdShift: number = 0.15;

    // ---- HoleLine (tốc độ tiến bình thường = ringSpeed) ----
    @property({ group: G_HOLE, type: Line2D, visible: isHole, tooltip: "Đường đi vẽ bằng Line2D: Point 0 = đầu vào, Point cuối = tâm hố. Kéo các Point để đổi hình đường.\nCó giá trị thì dùng đường này; để trống thì dùng Line 3D Ring.\nCác thông số tốc độ / khoảng cách tính theo đơn vị local của node gốc map." })
    holeLine2D: Line2D = null;
    @property({ group: G_HOLE, range: [0, 1, 0.01], slide: true, visible: isHole, tooltip: "Lúc vào game đầu hàng đứng ở đâu trên đường (0 = đầu vào, 1 = hố).\nChỉ dùng lúc bắt đầu; trong lúc chơi hàng được lùi thấp hơn mức này." })
    holeStart: number = 0.45;
    @property({ group: G_HOLE, range: [0, 1, 0.01], slide: true, visible: isHole, tooltip: "Trong lúc chơi, đầu hàng lùi quá mốc này (0 = đầu vào, 1 = hố) thì người mới mới chạy ra nhanh (Hole Rush Speed) để đường không bị trống.\nTrên mốc này hàng chỉ tiến đều theo Ring Speed. 0 = không bao giờ chạy bù." })
    holeRefill: number = 0.15;
    @property({ group: G_HOLE, min: 0, visible: isHole, tooltip: "Tốc độ chạy bù khi hàng ngắn hơn Hole Refill (đơn vị local / giây)." })
    holeRushSpeed: number = 2.5;
    @property({ group: G_HOLE, min: 0.01, step: 0.1, visible: isHole, tooltip: "Xe lấy mất row thì phần đầu hàng trôi về khép chỗ trống trong bao nhiêu giây. Bắt đầu ngay khi row rời đi.\nNhỏ = lùi nhanh, rõ. Lớn = trôi từ từ; quá lớn thì tốc độ lùi bằng tốc độ hàng tiến (Ring Speed) nên trông như đứng im." })
    holePullTime: number = 0.4;
    @property({ group: G_HOLE, min: 0, visible: isHole, tooltip: "Số giây giữa 2 row liên tiếp rời hàng lên cùng 1 xe." })
    holeBoardGap: number = 0.1;
    @property({ group: G_HOLE, min: 0, step: 0.01, visible: isHole, tooltip: "Người chạy ra xe men theo mép đường: lối trong cùng cách mép đường bao xa (đơn vị local)." })
    holeRunGap: number = 0.1;
    @property({ group: G_HOLE, type: CCInteger, range: [1, 6, 1], visible: isHole, tooltip: "Số lối chạy song song trong khe. Các màu dùng chung lối sát mép khi không chạm nhau; sắp chạm nhau thì mới sang lối kế tiếp.\nKhe giữa 2 làn đường phải rộng khoảng: 2 x Hole Run Gap + Số lối x Hole Run Lane Gap." })
    holeRunLanes: number = 3;
    @property({ group: G_HOLE, min: 0.05, step: 0.01, visible: isHole, tooltip: "Khoảng cách giữa 2 lối chạy cạnh nhau (đơn vị local). Nên lớn hơn bề ngang 1 người (Ring Lane Gap)." })
    holeRunLaneGap: number = 0.26;
    @property({ group: G_HOLE, min: 0, step: 0.1, visible: isHole, tooltip: "Mọi lối đều sắp chạm màu khác thì row đứng chờ tối đa bao nhiêu giây trước khi chạy đại lối ít chạm nhất.\nLớn = ít đè nhau hơn nhưng lên xe chậm hơn lúc đông. 0 = không chờ." })
    holeRunWait: number = 1;
    @property({ group: G_HOLE, visible: isHole, tooltip: "Vẽ đường người chạy ra xe trong editor (không hiện trong game).\n- Đỏ: đường men theo mép.\n- Xanh lá + mũi tên: đoạn được rẽ xuống xe." })
    showRunPath: boolean = true;
    @property({ group: G_HOLE, min: 0, visible: isHole, tooltip: "Row đầu còn cách cuối đường chừng này là tính chạm hố (thường = bán kính ngang của hố)." })
    holeRadius: number = 1;
    @property({ group: G_HOLE, min: 0, visible: isHole, tooltip: "Xe chỉ lấy người đã đi quá mốc này (đơn vị local, tính từ Point 0), kể cả khi đoạn trước đó lộ ra trong màn hình (màn hình ngang).\nNên đặt ở chỗ hết đoạn đuôi." })
    holeEnter: number = 1.6;
    @property({ group: G_HOLE, type: CCInteger, min: -1, visible: isHole, tooltip: "Màu (index trong Colors) của khối dẫn đầu hàng, vd 10 = hồng. Số row = đúng số ghế các xe màu đó, và màu này không ra thêm ở phía sau.\n-1 = không có khối dẫn đầu." })
    holeLeadColor: number = -1;

    @property({ group: G_MAP, tooltip: "Chiều chạy của ring:\n- Ring3D: bật = từ point cuối về point 0, tắt = từ point 0 tới point cuối.\n- RingFeeder: đảo chiều quay vòng ring." })
    ringReverse: boolean = true;

    // ---- RingFeeder ----
    @property({ group: G_FEEDER, type: Line2D, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Hàng chờ trái (người xếp theo -Y)." })
    line2D: Line2D = null;
    @property({ group: G_FEEDER, type: Line2D, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Hàng chờ phải." })
    line2D2: Line2D = null;
    @property({ group: G_FEEDER, type: Line2D, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Đường ring khép kín (điểm cuối trùng điểm đầu) mà các row quay vòng theo." })
    ringLine2D: Line2D = null;
    @property({ group: G_FEEDER, type: Node, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Tâm ring: row trên ring luôn quay mặt về điểm này.\nĐể trống = trung bình cộng các Point của Ring Line2D." })
    ringOrigin: Node = null;
    @property({ group: G_FEEDER, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Số slot cố định trên ring." })
    ringSlotCount: number = 40;
    @property({ group: G_FEEDER, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Số giây để ring quay hết 1 vòng." })
    ringRevolveSeconds: number = 10;
    @property({ group: G_FEEDER, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Góc (độ) cộng thêm vào góc mỗi slot để bù lệch giữa slot 0 và vị trí chính diện / feed thực tế." })
    ringAngleOffset: number = 180;
    @property({ group: G_FEEDER, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Góc bắt đầu vùng chính diện (row ở đây cùng màu xe trong slot thì lên xe)." })
    ringFrontAngleMin: number = 349;
    @property({ group: G_FEEDER, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Góc kết thúc vùng chính diện (có thể cắt qua mốc 0°)." })
    ringFrontAngleMax: number = 15;
    @property({ group: G_FEEDER, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Góc slot nhận row từ hàng chờ trái." })
    leftFeedAngle: number = 257;
    @property({ group: G_FEEDER, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Góc slot nhận row từ hàng chờ phải." })
    rightFeedAngle: number = 115;
    @property({ group: G_FEEDER, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Sai số (±độ) quanh Left Feed Angle để được feed." })
    leftFeedAngleTolerance: number = 15;
    @property({ group: G_FEEDER, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Sai số (±độ) quanh Right Feed Angle để được feed." })
    rightFeedAngleTolerance: number = 15;
    @property({ group: G_FEEDER, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Khoảng cách giữa các row trên hàng chờ (quyết định số row mỗi hàng)." })
    rowLineSpacing: number = 0.25;
    @property({ group: G_FEEDER, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Căn tâm row (không phải người đầu tiên) vào đúng path — áp dụng cho cả ring lẫn 2 hàng chờ." })
    rowCentered: boolean = true;
    @property({ group: G_FEEDER, visible() { return this.kind == MapKind.RingFeeder; }, tooltip: "Số row màu Start Pink Color xếp thành 1 dải liền nhau trên ring ngay lúc vào game (0 = tắt)." })
    startPinkRows: number = 0;
    @property({ group: G_FEEDER, visible() { return this.kind == MapKind.RingFeeder && this.startPinkRows > 0; }, tooltip: "Màu (index trong bảng màu xe/người) của dải đầu game." })
    startPinkColor: number = 4;
    @property({ group: G_FEEDER, visible() { return this.kind == MapKind.RingFeeder && this.startPinkRows > 0; }, tooltip: "Góc (độ) tâm của dải lúc bắt đầu — 0 = đỉnh ring, 180 = chính diện." })
    startPinkAngle: number = 180;

    // ---- Gizmo đường chạy ra xe (chỉ trong editor) ----
    private routeGizmo: HoleRouteGizmo = null;
    private routeKey = '';

    update() {
        if(!EDITOR_NOT_IN_PREVIEW) return;
        let line = this.kind == MapKind.HoleLine && this.showRunPath && this.holeLine2D?.isValid ? this.holeLine2D : null;
        // kéo Point / đổi bề rộng / đổi khe -> khoá đổi -> vẽ lại
        let key = line ? [line.strokeWidth, line.smoothStep, line.tension, this.holeRunGap, this.holeRunLanes, this.holeRunLaneGap,
            ...(line.node.getChildByName('Points')?.children ?? []).map(p => p.position.x.toFixed(1) + ',' + p.position.y.toFixed(1))].join() : '';
        if(key == this.routeKey) return;
        this.routeKey = key;
        this.drawRoute(line);
    }

    drawRoute(line: Line2D) {
        if(!line) { this.routeGizmo?.clear(); return; }
        this.routeGizmo = this.routeGizmo ?? new HoleRouteGizmo();
        line.init();
        // Line2D có thể chưa kịp dựng lại trong khung này
        if(line.checkPointChange()) line.change();
        this.routeGizmo.draw(line, this.node, this.holeRunGap, this.holeRunLanes, this.holeRunLaneGap);
        (globalThis as any).cce?.Engine?.repaintInEditMode?.();
    }

    onDisable() {
        this.routeGizmo?.clear();
        this.routeKey = '';
    }
}
