import { _decorator, Animation, Camera, CCInteger, CCObject, color, Color, Component, director, EffectAsset, Enum, EventKeyboard, EventTouch, ImageAsset, Input, input, instantiate, KeyCode, Label, Layers, Mat4, Material, misc, MeshRenderer, Node, ParticleSystem, quat, Quat, rect, Sprite, SpriteFrame, sys, Texture2D, toDegree, toRadian, Tween, tween, UIOpacity, UITransform, UIRenderer, v2, view, v3, Vec2, Vec3 } from 'cc';
import { Mats } from '../Misc/Mats';
import { Bus } from './Bus';
import { BusImpostor } from './BusImpostor';
import { EDITOR, EDITOR_NOT_IN_PREVIEW,} from 'cc/env';
import { ui } from '../Manager/UI';
import Ulis, { cEasing, nearestAngle, rect3, Rect3, splitSum } from '../Misc/Ulis';
import { sm, SoundType } from '../Manager/SoundManager';
import { AppLovinAnalytics } from '../Tool/AppLovinAnalytics';
import { Slot } from './Slot';
import { Bound } from './Bound';
import { Human } from './Human';
import { pm } from '../Pool/PoolManager';
import { PoolMember, PoolType } from '../Pool/PoolMember';
import { BusData, CachedPaths, Colors, ColorType, HumanData, LinearHumanData, ObstacleData } from './Data';
import { findNearestColor, getPixel, readImagePixels, SandSimulationChunked, savePNG } from '../Sand/SandSimulation';
import { AStar, getNeightbors } from '../Misc/AStar';
import { truncate } from './BoxCreator';
import { Line3DRing, RingExit, RingShape } from '../../Misc/Line2D/Line3DRing';
import { Line2D } from '../../Misc/Line2D/Line2D';
import { GameMap, MapKind } from './GameMap';
import { HumanGroup } from './HumanGroup';
import { HoleLine } from './HoleLine';
import { HolePath2D } from './HoleRoute';
// Cách sắp thứ tự row người đi vào ring (SpawnMode.Data / map RingFeeder).
export enum RowOrder {
    Data = 0,       // giữ nguyên thứ tự LinearHumanData
    LoopColors = 1, // màu 0..7 xoay vòng, mỗi màu rowsPerColor row
    BusOrder = 2,   // theo thứ tự xe mở được (ObstacleData) — dễ thắng, luôn có cách giải
}

// Màu row được sinh trên ring: Data = theo LinearHumanData (đúng số row mỗi màu = số ghế xe, sắp theo rowOrder),
// ColorLoop = từng cụm loopRowsMin..loopRowsMax row liên tiếp cùng màu, lần lượt theo màu các xe, lặp vòng mãi (người vô hạn)
export enum SpawnMode { Data, ColorLoop }
Enum(SpawnMode);

// Hết row cần sinh (Data đã phát hết) mà ring còn ô trống: None = để trống,
// WinColors = lấp bằng màu xe còn chờ người (dư người giúp thắng), LevelColors = lấp bằng mọi màu có trong màn
export enum FillMode { None, WinColors, LevelColors }
Enum(FillMode);

const { ccclass, property, executeInEditMode } = _decorator;

// Nhóm (header) hiển thị trong Inspector
const G_STORE = { name: "Store & Hướng dẫn", id: "store", displayOrder: 1, style: "section" };
const G_LOOK = { name: "Màu & Hiển thị người", id: "look", displayOrder: 2, style: "section" };
const G_SPAWN = { name: "Sinh người lên ring", id: "spawn", displayOrder: 3, style: "section" };
const G_HUMAN_RUN = { name: "Tốc độ người chạy", id: "humanRun", displayOrder: 4, style: "section" };
const G_MOVE = { name: "Tốc độ xe", id: "move", displayOrder: 4, style: "section" };
const G_INTRO = { name: "Intro (màn tối + khung sáng)", id: "intro", displayOrder: 5, style: "section" };
const G_TOOL = { name: "Công cụ Editor", id: "tool", displayOrder: 6, style: "section" };

export var gm: Game = null;

// 1 row người đang chạy trên Line3DRing (ô cố định trong Game.ringSlots, cả row cùng màu)
export class RingRow {
    humans: Human[] = [];
    color: ColorType = ColorType.White;
    // ô trên ring (Human.onRing() dựa vào đây), -1 = đã rời ring
    slotIndex: number = -1;
    // làn của từng người (song song với humans) -> rời row không làm người còn lại xô lệch
    lanes: number[] = [];
    // quãng đường lần trước, để biết row vừa vòng từ cuối đường về đầu vào
    lastDis: number = -1;
    wrapped: boolean = false;
    // stopFinishedSpawn: màu row vừa hết xe lúc cụm của nó đang ra ở đầu vào -> được hiện lại 1 lần cho hết lượt
    finishTurn: boolean = false;
}

// 1 row người của map RingFeeder: trên ring (node cố định theo slot) hoặc trên 1 trong 2 hàng chờ
export class HumanRow {
    node: Node = null;
    humans: Human[] = [];
    color: ColorType = ColorType.White;
    // Row trên ring: index CỐ ĐỊNH trong this.ringRows (0..ringSlotCount-1) — node/index không
    // bao giờ đổi trong suốt game, chỉ có `humans`/`color` bên trong thay đổi khi feed vào/ra
    // (xem Game.updateRingSlots()/feedSlotFrom()). Row trên hàng chờ: không dùng.
    slotIndex: number = -1;
    // true trong lúc đang chuyển người từ hàng chờ vào (feedSlotFrom) — chặn checkBus()/
    // tryFeedEmptySlots() động vào.
    moving: boolean = false;
}

// Tên hiển thị theo đúng màu trong bảng Game.colors của scene (index màu), khác tên ColorType.
// Đổi màu trong Game.colors thì sửa lại tên ở đây cho khớp; giá trị lưu vẫn là index nên không mất dữ liệu.
export const RingColor = Enum({
    "0 - Trắng": 0,
    "1 - Xám": 1,
    "2 - Đen": 2,
    "3 - Vàng nhạt": 3,
    "4 - Cam": 4,
    "5 - Nâu nhạt": 5,
    "6 - Nâu": 6,
    "7 - Đỏ": 7,
    "8 - Đỏ sẫm": 8,
    "9 - Hồng nhạt": 9,
    "10 - Hồng": 10,
    "11 - Xanh ngọc": 11,
    "12 - Xanh dương": 12,
    "13 - Tím nhạt": 13,
    "14 - Tím": 14,
    "15 - Xanh chanh": 15,
    "16 - Xanh lá": 16,
    "17 - Xanh lá đậm": 17,
    "18 - Màu da": 18,
    "19 - Xanh lơ": 19,
    "20 - Xanh lơ nhạt": 20,
    "21 - Vàng": 21,
});

/** Tỷ lệ ra người của 1 màu (ColorLoop): nhân độ dài cụm row của màu đó */
@ccclass('ColorSpawnWeight')
export class ColorSpawnWeight {
    @property({ type: RingColor, tooltip: "Màu (theo index trong Game.colors)." }) color: number = 0;
    @property({ min: 0, tooltip: "Hệ số nhân số row của cụm màu này (mặc định 1).\n>1 = cụm dài hơn, <1 = cụm vẫn đủ Loop Rows Min..Max nhưng ra thưa hơn (0.5 = nửa số vòng), 0 = không ra màu này (trừ khi mọi màu đều 0)." })
    weight: number = 1;
    @property({ tooltip: "Chỉ sinh đúng số row bằng tổng số ghế của các xe màu này (1 ghế = 1 row), không sinh thừa.\nRow chưa được đón vẫn chạy vòng trên ring tới khi lên xe; phát đủ rồi thì ô của màu này được lấp bằng màu bên cạnh.\nDùng cho màu có ít xe." })
    exact: boolean = false;
    constructor(color = 0, weight = 1) { this.color = color; this.weight = weight; }
}

@ccclass('Game')
@executeInEditMode(true)
export class Game extends Component {
    @property({ group: G_STORE, tooltip: "Số lần bấm xe để mở Store.\n- Mỗi lần bấm 1 xe đi ra (count++) được tính 1 lần.\n- Đủ số này HOẶC tiến độ đạt 100% (hết xe) thì khoá chạm và gọi ui.bindingToStore().\n- Bản native tự ép thành 9999 (không mở Store giữa chừng)." })
    clicksToStore: number = 12;
    count: number = 0;
    progress: number = 0;
    won: boolean = false;
    @property({ group: G_STORE, tooltip: "Bật/tắt tay hướng dẫn (hand tutorial).\nTắt thì không hiện tay ở bất kỳ đâu; Intro vẫn khoanh sáng xe đầu tiên trong Tap Indices." })
    useHand: boolean = true;
    @property({ group: G_STORE, visible() { return this.useHand; }, tooltip: "Số giây chờ kể từ lúc vào game, nếu người chơi vẫn chưa bấm lần nào thì hiện tay hướng dẫn (tut).\nBấm trước thời gian này thì không hiện." })
    tutTime: number = 3;
    @property({ group: G_STORE, type: Animation, tooltip: "Animation báo hết slot trống (Bus.ts gọi play() khi bấm xe mà không còn slot để đỗ)." })
    noSlot: Animation = null!
    humanSize: Vec2 = v2(47, 52);
    @property({ group: G_STORE, type: [CCInteger], tooltip: "Index các xe (theo thứ tự mảng buses = thứ tự BusData) mà tay hướng dẫn chỉ vào lần lượt.\n- Phần tử đầu cũng là xe được khoanh sáng ở Intro.\n- Bấm đúng xe đang chỉ thì tay chuyển sang xe tiếp theo.\n- Lưu ý: sau khi Save Bus Data hoặc đổi map, kiểm tra lại index còn trỏ đúng xe đi được không." })
    tapIndices: number[] = [105];
    introBus: Node = null;
    humanDis: Vec2 = v2(0.255, 0.255);
    disHuman: number = 0.016;
    disMul: Vec2 = v2(0.016, 0.016);
    @property({ group: G_LOOK, type: SpriteFrame, tooltip: "Sprite người màu đen, chỉ dùng khi bật human2D (Human.ts gán cho người màu Black)." })
    blackHuman: SpriteFrame = null!;

    @property({ group: G_LOOK, type: [Color], tooltip: "Bảng màu dùng chung cho xe và người.\n- Index phải khớp enum ColorType trong Data.ts (0 = White, 1 = Gray, ...).\n- BusData / LinearHumanData lưu màu theo index này nên KHÔNG đổi thứ tự / chèn giữa; chỉ chỉnh giá trị màu." })
    colors: Color[] = [];
    @property({ group: G_LOOK, type: [Color], tooltip: "Màu riêng cho XE, ghi đè Colors theo cùng index (người vẫn dùng Colors).\n- Alpha = 0 hoặc để trống -> xe dùng màu chung trong Colors.\n- VD index 4 (hồng) = #CF4AAE để xe hồng giống mẫu." })
    busColors: Color[] = [];

    // bảng màu cho xe = Colors, ghi đè bằng busColors nếu có (alpha > 0)
    getBusColors(): Color[] {
        return this.colors.map((c, i) => {
            let o = this.busColors[i];
            return o && o.a > 0 ? o.clone() : c.clone();
        });
    }

    boxMats: Material[] = [];
    humanMats: Material[] = []; 

    mat: Node = null;
    human: Node = null;
    bus: Node = null;
    touch: Node = null;
    touchNode: Node = null;
    slot: Node = null;
    bound: Bound = null;
    sand: Node = null;
    linear: Node = null;
    brain: Node = null;
    brainText: Label = null!;

    @property({ group: G_SPAWN, tooltip: "Số người đứng ngang trong 1 row trên ring (cả row cùng màu).\n- Bề ngang đường Line3DRing tự tính = humanPerRow * ringLaneGap + 2 gờ.\n- Xe lấy người theo row, nên số ghế xe nên là bội số của số này." })
    humanPerRow: number = 4;
    @property({ group: G_SPAWN, type: SpawnMode, visible() { return !this.isFeeder(); }, tooltip: "(Map Ring3D) Cách chọn màu cho row mới sinh trên ring:\n- Data: theo LinearHumanData, đúng số row mỗi màu = số ghế xe màu đó, sắp theo Row Order. Phát hết thì lấp ô trống theo Fill Mode.\n- ColorLoop: mỗi màu ra liền 1 cụm Loop Rows Min..Max row, lần lượt theo màu các xe, hết vòng quay lại màu đầu (người vô hạn, không bao giờ hết).\nMap RingFeeder luôn theo Data (Row Order)." })
    spawnMode: SpawnMode = SpawnMode.ColorLoop;
    @property({ group: G_SPAWN, type: Enum(RowOrder), visible() { return this.usesRowData(); }, tooltip: "(Data / map RingFeeder) Thứ tự các row:\n- Data: giữ nguyên thứ tự LinearHumanData.\n- LoopColors: màu 0..7 xoay vòng, mỗi lượt Rows Per Color row.\n- BusOrder: người của các xe đang thoát được (theo ObstacleData) ra trước → dễ thắng, luôn có cách giải." })
    rowOrder: RowOrder = RowOrder.BusOrder;
    @property({ group: G_SPAWN, visible() { return this.usesRowData(); }, tooltip: "(Data / map RingFeeder) Số row liên tiếp cùng màu mỗi lượt khi xoay vòng màu (LoopColors / BusOrder).\n0 = giữ nguyên thứ tự LinearHumanData." })
    rowsPerColor: number = 4;
    @property({ group: G_SPAWN, visible() { return this.usesRowData(); }, tooltip: "(Data / map RingFeeder + BusOrder) Số xe được xen kẽ row cùng lúc.\n1 = phát hết người của xe này mới sang xe sau; lớn hơn = các màu đan xen nhiều hơn, khó hơn." })
    busOrderWindow: number = 3;
    @property({ group: G_SPAWN, type: CCInteger, min: 1, visible() { return !this.isFeeder() && this.spawnMode == SpawnMode.ColorLoop; }, tooltip: "(ColorLoop) Số row ít nhất của 1 cụm cùng màu." })
    loopRowsMin: number = 4;
    @property({ group: G_SPAWN, type: CCInteger, min: 1, visible() { return !this.isFeeder() && this.spawnMode == SpawnMode.ColorLoop; }, tooltip: "(ColorLoop) Số row nhiều nhất của 1 cụm cùng màu.\nMỗi cụm chọn ngẫu nhiên trong khoảng Min..Max; đặt Min = Max để mọi cụm dài bằng nhau." })
    loopRowsMax: number = 4;
    @property({ group: G_SPAWN, visible() { return !this.isFeeder() && this.spawnMode == SpawnMode.ColorLoop; }, tooltip: "(ColorLoop) Xử lý màu đã hết xe cần người:\n- Tắt: cụm màu đó vẫn chạy trên ring, chuỗi màu vẫn quay đều mọi màu trong màn.\n- Bật: đổi ngay cả cụm sang màu còn cần và bỏ màu đó khỏi chuỗi → ring chỉ còn màu có ích, dễ thắng hơn." })
    recolorFinished: boolean = false;
    @property({ group: G_SPAWN, type: [ColorSpawnWeight], visible() { return !this.isFeeder() && this.spawnMode == SpawnMode.ColorLoop; }, tooltip: "(ColorLoop) Tỷ lệ ra người theo màu: thêm dòng cho màu muốn chỉnh, hệ số nhân vào số row của cụm (Loop Rows Min..Max).\nVd: Red 2 = cụm đỏ dài gấp đôi, Blue 0.5 = cụm xanh vẫn đủ Min..Max row nhưng chỉ ra nửa số vòng. Màu không liệt kê = 1." })
    colorWeights: ColorSpawnWeight[] = [];
    @property({ group: G_SPAWN, visible() { return !this.isFeeder() && this.spawnMode == SpawnMode.ColorLoop; }, tooltip: "(ColorLoop) Tick để điền Color Weights bằng đúng các màu xe có trong màn (theo BusData), giữ hệ số đã nhập; màu không còn trong màn bị bỏ.\nSau đó chỉ cần sửa số Weight của từng màu rồi lưu scene." })
    get fillColorWeights() { return false; }
    set fillColorWeights(v: boolean) {
        if(!v) return;
        let old = this.colorWeights ?? [];
        this.colorWeights = this.levelColors().sort((a, b) => a - b)
            .map(c => new ColorSpawnWeight(c, old.find(x => x.color == c)?.weight ?? 1));
    }
    @property({ group: G_SPAWN, visible() { return !this.isFeeder() && this.spawnMode == SpawnMode.ColorLoop && !this.recolorFinished; }, tooltip: "(ColorLoop) Ngừng sinh người của màu vừa hết xe (không còn xe nào ở bãi hay trong slot cần màu đó):\n- Cụm màu đó đang ra ở đầu vào thì vẫn ra nốt lượt đó.\n- Sau đó row màu đó chạy hết đường thì biến mất, không hiện lại ở đầu vào nữa; ô trống được lấp bằng màu còn cần.\n- Người còn thừa đang chạy trên ring không bị đổi màu đột ngột.\nKhác Recolor Finished: không tô lại ngay cả cụm, chỉ ngừng sinh thêm." })
    stopFinishedSpawn: boolean = false;
    @property({ group: G_SPAWN, type: FillMode, visible() { return !this.isFeeder() && this.spawnMode == SpawnMode.Data; }, tooltip: "(Data) Khi đã phát hết row cho mọi xe mà ring còn ô trống:\n- None: để trống.\n- WinColors: lấp bằng màu các xe còn chờ người (dư người giúp thắng).\n- LevelColors: lấp bằng mọi màu có trong màn." })
    fillMode: FillMode = FillMode.LevelColors;

    @property({ group: G_SPAWN, min: 0, tooltip: "Khoảng cách giữa 2 row liên tiếp trên ring (đơn vị local Line3DRing).\nLớn hơn = row thưa hơn, ít người hơn.\n0 = dùng giá trị Ring Row Spacing của map." })
    rowSpacing: number = 0;
    @property({ group: G_SPAWN, min: 0, tooltip: "Scale người trên ring so với người ở node Human.\n0 = dùng giá trị Ring Human Scale của map." })
    humanScale: number = 0;

    // Map đang dùng (GameMap ở gốc prefab Map_* dưới Linear, MapManager chọn). Đường đi + thông số
    // ring nằm trong map; các getter dưới đây đọc từ map để code ring giữ nguyên cách gọi.
    map: GameMap = null;

    isFeeder() { return this.map?.kind == MapKind.RingFeeder; }
    usesRowData() { return this.isFeeder() || this.spawnMode == SpawnMode.Data; }

    get line3DRing() { return this.map?.line3DRing ?? null; }
    get exitPoints() { return this.map?.exitPoints ?? []; }
    get ringSpeed() { return this.map.ringSpeed; }
    // SnakeLoop luôn chạy từ đầu đường rắn vào vòng, không đảo chiều
    get ringReverse() { return this.map.ringReverse && this.line3DRing?.shape != RingShape.SnakeLoop; }
    get ringRowSpacing() { return this.rowSpacing > 0 ? this.rowSpacing : this.map.ringRowSpacing; }
    get ringLaneGap() { return this.map.ringLaneGap; }
    get ringPrefill() { return this.map.ringPrefill; }
    get ringHumanScale() { return this.humanScale > 0 ? this.humanScale : this.map.ringHumanScale; }
    get ringFade() { return this.map.ringFade; }
    get crowdMix() { return this.map.crowdMix ?? 32; }
    get crowdJitter() { return this.map.crowdJitter ?? 1; }
    get crowdShift() { return this.map.crowdShift ?? 0; }

    get ringSlotCount() { return this.map.ringSlotCount; }
    get ringRevolveSeconds() { return this.map.ringRevolveSeconds; }
    get ringAngleOffset() { return this.map.ringAngleOffset; }
    get ringFrontAngleMin() { return this.map.ringFrontAngleMin; }
    get ringFrontAngleMax() { return this.map.ringFrontAngleMax; }
    get leftFeedAngle() { return this.map.leftFeedAngle; }
    get rightFeedAngle() { return this.map.rightFeedAngle; }
    get leftFeedAngleTolerance() { return this.map.leftFeedAngleTolerance; }
    get rightFeedAngleTolerance() { return this.map.rightFeedAngleTolerance; }
    get rowLineSpacing() { return this.map.rowLineSpacing; }
    get rowCentered() { return this.map.rowCentered; }
    get startPinkRows() { return this.map.startPinkRows; }
    get startPinkColor() { return this.map.startPinkColor; }
    get startPinkAngle() { return this.map.startPinkAngle; }

    buses: Bus[] = [];
    slots: Slot[] = [];
    humans: Human[] = [];
    movingHumans: Human[] = [];
    movingHumanRoot: Node = null;

    first: boolean = true;

    colorHumans: Human[][] = [];
    humanMatrix: Human[][] = [];
    empties: Vec2[] = [];

    tData: Uint8Array = new Uint8Array(0);

    lose: boolean = false;


    data: any[] = [];

    outsideHumans: Human[] = [];

    // hệ số THỜI GIAN di chuyển xe (Ulis.moveTo: time = quãng đường / 10 * busSpeed) — nhỏ hơn = nhanh hơn.
    // 1 / 1.5 = xe chạy nhanh gấp 1.5 lần so với ban đầu (1).
    @property({ group: G_MOVE, min: 0.05, step: 0.05, tooltip: "Hệ số THỜI GIAN xe chạy: thời gian = quãng đường / 10 × Bus Speed.\n- NHỎ hơn = xe chạy NHANH hơn (0.5 = nhanh gấp 2, 1 = tốc độ gốc, 2 = chậm gấp 2).\n- Áp dụng cho mọi đoạn xe chạy: ra đường vào slot, đâm xe chặn rồi lùi về, chạy ra khỏi slot khi đầy khách." })
    busSpeed: number = 1 / 1.5;
    @property({ group: G_HUMAN_RUN, min: 0.05, step: 0.05, tooltip: "Hệ số THỜI GIAN người chạy lên xe: thời gian = quãng đường / 10 × Human Speed.\n- NHỎ hơn = chạy NHANH hơn (1 = nhanh gấp 2 so với 2, 4 = chậm một nửa).\n- Áp dụng cho mọi map. Tốc độ của người còn trong hàng chỉnh ở GameMap (Ring Speed)." })
    humanSpeed: number = 2;
    @property({ group: G_HUMAN_RUN, range: [0.1, 5, 0.05], slide: true, tooltip: "Nhịp động tác chạy (vung tay, bước chân) của MỌI người: đang đi trong hàng / ring và đang chạy lên xe. LỚN hơn = nhanh hơn.\n- Không đổi tốc độ di chuyển (trong ring: GameMap > Ring Speed; lên xe: Human Speed)." })
    humanRunAnimSpeed: number = 2;

    sumBus: number[] = [];
    sumHuman: any = [];

    totalChallenge: number = 0;
    taps: Node[] = [];
    tutTween: Tween<any> = null!;

    @property({ group: G_LOOK, tooltip: "Kiểu hiển thị người:\n- Bật: sprite 2D (nhẹ, hợp playable nhiều người).\n- Tắt: model 3D có animation + bóng.\nĐổi xong cần mở lại scene / chạy lại để người được sinh lại." })
    human2D: boolean = false;
    @property({ group: G_LOOK, tooltip: "Chụp các xe đang đứng yên thành 1 ảnh lúc vào game: WCam chỉ vẽ 1 tấm phẳng thay cho cả bãi xe 3D (bớt ~370k tam giác mỗi frame).\n- Xe bị bấm / bị va thì thành xe 3D để chạy, ảnh tự chụp lại.\n- Tắt: vẽ mọi xe 3D như cũ (để so sánh)." })
    bakeBuses: boolean = true;
    @property({ group: G_LOOK, type: EffectAsset, visible() { return this.bakeBuses; }, tooltip: "Shader của tấm ảnh xe (8.Models/Shaders/BusImpostor.effect)." })
    busImpostorEffect: EffectAsset = null;
    busImpostor: BusImpostor = null;
    @property({ group: G_TOOL, tooltip: "Chế độ chỉnh level khi chạy preview (không dùng khi build thật):\n- Bấm xe để xoay thay vì cho xe chạy.\n- Phím A: đổi kiểu xoay (180° → 90° → góc thường).\n- Phím Space: lưu BusData (như Save Bus Data, nhưng chỉ in ra console)." })
    tool: boolean = false;

    @property({ group: G_TOOL, tooltip: "Tick để xuất dữ liệu pixel người hiện tại ra file Human.png (công cụ, không lưu giá trị)." })
    set savePNG(v: boolean) {
        savePNG(this.tData, this.humanSize.x, this.humanSize.y, "Human.png");
    }
    get savePNG() { return false; }

    @property({ group: G_TOOL, tooltip: "Tick để lưu toàn bộ xe đang có trên scene vào Data.ts:\n- Ghi BusData (kiểu xe, màu, vị trí, góc, cỡ riêng).\n- Tự tính lại ObstacleData (xe nào chặn xe nào) và LinearHumanData (người theo số ghế xe).\n- Dựng lại xe từ data mới ngay trong editor.\nNhớ lưu scene sau khi chỉnh xe, và kiểm tra lại Tap Indices." })
    set saveBusData(v: boolean) {
        this.saveBuses();
    }
    get saveBusData() { return false; }

    @property
    private _busScale: number = 1.2;
    @property({ group: G_TOOL, min: 0.1, step: 0.01, tooltip: "Kích thước xe (scale node của từng xe trong Bus), không đổi vị trí / hướng / số lượng xe.\n- Va chạm (Bus.size) phóng theo nên ObstacleData phải tính lại: đổi xong tick Save Bus Data.\n- Xe vào slot vẫn giữ cỡ cũ." })
    get busScale() { return this._busScale; }
    set busScale(v: number) {
        // nhân theo tỉ lệ để giữ cỡ riêng từng xe (BusData cột 6)
        let r = v / this._busScale;
        this._busScale = v;
        this.bus?.getComponentsInChildren(Bus).forEach(b => {
            let s = b.node.scale.x * r;
            b.node.setScale(s, s, s);
        });
    }

    @property
    private _busSpacing: Vec2 = v2(1, 1);
    @property({ group: G_TOOL, type: Vec2, tooltip: "Hệ số giãn cách các xe (x = chiều ngang, y = chiều dọc), 1 = như BusData gốc.\n- Giãn quanh tâm bãi xe (bãi nở đều 2 phía), không đổi cỡ / hướng / số lượng xe.\n- BusData vẫn lưu ở toạ độ gốc (Save Bus Data tự chia lại hệ số này).\n- Giãn khác nhau giữa 2 chiều có thể đổi xe nào chặn xe nào: chỉnh xong tick Save Bus Data." })
    get busSpacing() { return this._busSpacing; }
    set busSpacing(v: Vec2) {
        let sx = Math.max(0.1, v.x), sy = Math.max(0.1, v.y);
        let rx = sx / this._busSpacing.x, ry = sy / this._busSpacing.y;
        this._busSpacing = v2(sx, sy);
        let buses = this.bus?.getComponentsInChildren(Bus) ?? [];
        let c = this.getBoundsCenter(buses.map(b => b.node.position));
        buses.forEach(b => {
            let p = b.node.position;
            b.node.setPosition(c.x + (p.x - c.x) * rx, c.y + (p.y - c.y) * ry, p.z);
        });
    }

    // tâm khung bao các vị trí xe — giãn quanh tâm này nên bãi xe nở đều 2 phía, tâm không đổi khi giãn
    getBoundsCenter(ps: Readonly<Vec3>[]): Vec2 {
        if(!ps.length) return v2(0, 0);
        let xs = ps.map(p => p.x), ys = ps.map(p => p.y);
        return v2((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2);
    }

    // Gộp Print Bus Data + Print Block Data + Print Cached Path: đọc xe trên scene → BusData, dựng lại xe
    // từ data (spawn mới theo `type` nên đổi kiểu xe trong Inspector cũng ăn), tính ObstacleData +
    // LinearHumanData từ xe vừa dựng, rồi ghi đè 3 mảng đó trong Data.ts. Mảng import được sửa
    // tại chỗ nên scene dùng data mới luôn, không cần chờ compile lại. Ngoài editor chỉ in ra console.
    async saveBuses() {
        this.printData();
        let sceneBuses = this.bus.getComponentsInChildren(Bus);
        let c = this.getBoundsCenter(sceneBuses.map(b => b.node.position));
        let busData = sceneBuses.map(bus => {
            let x = (c.x + (bus.node.position.x - c.x) / this._busSpacing.x) / this.disMul.x;
            let y = (c.y + (bus.node.position.y - c.y) / this._busSpacing.y) / this.disMul.y;
            // cỡ riêng của xe so với busScale; làm tròn (không truncate) vì scale là float32: 0.82 đọc ra 0.81999...
            let s = Math.round(bus.node.scale.x / this._busScale * 1000) / 1000;
            return [bus.type - PoolType.Bus, bus.dColor, truncate(x, 3), truncate(y, 3), truncate(bus.node.eulerAngles.z, 3), s];
        });
        BusData.length = 0;
        BusData.push(...busData);

        if(EDITOR) {
            // Xoá hết xe cũ rồi dựng lại từ BusData — xe đổi `type` sẽ được spawn đúng prefab mới.
            this.bus.getComponentsInChildren(Bus).forEach(b => {
                b.node.removeFromParent();
                b.node.destroy();
            });
            this.initBuses();
        } else {
            // Preview (tool mode, Space): không dựng lại giữa game, chỉ tính từ xe hiện có.
            this.buses = this.bus.getComponentsInChildren(Bus);
        }

        let obstacleData = this.buses.map(b => {
            b.obstascles = [];
            this.onBox(b, true);
            return b.obstascles.map(c => this.buses.indexOf(c.getComponent(Bus)));
        });
        ObstacleData.length = 0;
        ObstacleData.push(...obstacleData);

        let humanData = this.getHumanDataFromBuses();
        LinearHumanData.length = 0;
        LinearHumanData.push(...humanData);

        if(!EDITOR) {
            console.log("Bus Data");
            console.log(JSON.stringify(BusData));
            console.log("Obstacle Data");
            console.log(JSON.stringify(ObstacleData));
            console.log("Linear Human Data");
            console.log(JSON.stringify(LinearHumanData));
            return;
        }
        await this.writeDataFile({ BusData, ObstacleData, LinearHumanData });
    }

    // Ghi đè các dòng `export const <tên> = [...]` trong Data.ts (mỗi mảng nằm trên 1 dòng).
    async writeDataFile(values: { [name: string]: any[] }) {
        const url = "db://assets/7.Scripts/Gameplay/Data.ts";
        const Editor = (globalThis as any).Editor;
        const fs = (globalThis as any).require?.("fs");
        if(!Editor || !fs) {
            console.error("Save Bus Data: không truy cập được Editor/fs để ghi Data.ts");
            return;
        }
        const path: string = await Editor.Message.request("asset-db", "query-path", url);
        let text: string = fs.readFileSync(path, "utf8");
        for(let name in values) {
            const reg = new RegExp("(export const " + name + "\\s*=\\s*).*$", "m");
            if(!reg.test(text)) {
                console.error("Save Bus Data: không tìm thấy " + name + " trong Data.ts");
                return;
            }
            text = text.replace(reg, (_, head) => head + JSON.stringify(values[name]) + " ");
        }
        await Editor.Message.request("asset-db", "save-asset", url, text);
        console.log("Save Bus Data: đã lưu " + BusData.length + " xe vào Data.ts");
    }

    onMatChange() {
        let mats = this.mat.getComponentsInChildren(Mats);
        this.boxMats = mats[0].mats;
        this.humanMats = mats[1].mats;
        this.buses.forEach(b => b.setColor());
        this.humans.forEach(h => h.setColor());
        this.busImpostor?.refresh();
    }

    // chụp xe đứng yên thành 1 ảnh (BusImpostor). Thiếu shader / camera thì vẽ xe 3D như cũ.
    initBusImpostor() {
        if(!this.bakeBuses) return;
        if(!this.busImpostorEffect) { console.warn("Game: bật Bake Buses nhưng chưa gán Bus Impostor Effect -> vẽ xe 3D như cũ"); return; }
        const cam = ui?.wCamera ?? director.getScene()?.getComponentsInChildren(Camera).find(c => c.node.name == "WCam");
        if(!cam) return;
        const imp = this.getComponent(BusImpostor) ?? this.addComponent(BusImpostor);
        if(imp.setup(cam, this.bus, this.busImpostorEffect, this.buses)) this.busImpostor = imp;
    }
    
    
    initTaps() {
        this.taps = this.tapIndices.map(i => this.buses[i].node);
        this.startIntro(this.taps[0]);
        // this.tut();

        setTimeout(() => {
            if(this.first) this.tut();
        }, this.tutTime * 1000);
    }

    // Intro: node World/Scenes/UI/Black (WCam) phủ tối cả màn hình; trong lúc intro ẩn sprite của
    // Black, thay bằng nhóm con "IntroSpot": 1 khung vuông bo góc ôm xe hướng dẫn (trong khung
    // trong suốt, viền trắng phát sáng) + 4 mảng tối phủ phần còn lại. Tự tắt sau introDuration giây.
    startIntro(bus: Node) {
        // bỏ tick Use Intro (hoặc introDuration = 0): bỏ hẳn intro (không màn tối, không khung sáng)
        if(!bus || !this.useIntro || this.introDuration <= 0) return;
        // Black để tắt sẵn trong scene (không phủ tối Scene editor), lúc chạy mới bật lên cho intro
        const black = this.getIntroBlack();
        if(black && this.introDuration > 0) {
            black.active = true;
            this.dimIntroUI(true);
            // UI kéo bề ngang / bám mép (widthNodes, bindings) sau khi khởi tạo -> đo lại vùng phủ ở frame sau
            this.scheduleOnce(() => { if(this.introBus) this.dimIntroUI(true); }, 0);
        }
        this.introBus = bus;
        // Đợi 1 frame cho worldBounds của mesh cập nhật rồi mới đo vị trí/kích thước xe
        this.scheduleOnce(() => this.createIntroSpot(), 0);
        this.scheduleOnce(() => this.autoEndIntro(), this.introDuration);
    }

    @property({ group: G_INTRO, tooltip: "Tick: đầu game phủ màn tối, chừa khung sáng quanh xe đầu tiên trong Tap Indices.\nBỏ tick: không có intro, vào game là sáng luôn (tay hướng dẫn vẫn chạy)." })
    useIntro: boolean = true;
    @property({ group: G_INTRO, visible() { return this.useIntro; }, tooltip: "Số giây màn tối intro tự tắt (không cần bấm).\nIntro phủ tối cả màn, chỉ chừa khung sáng quanh xe đầu tiên trong Tap Indices." })
    introDuration: number = 2.5;
    @property({ group: G_INTRO, visible() { return this.useIntro; }, tooltip: "Khoảng hở từ xe tới viền khung sáng, tính theo tỉ lệ cạnh ngắn của xe (0.2 = 20% bề ngang xe)." })
    spotPadding: number = 0.2;
    @property({ group: G_INTRO, visible() { return this.useIntro; }, tooltip: "Bán kính bo góc khung sáng, tỉ lệ cạnh ngắn của xe (0 = góc vuông)." })
    spotCorner: number = 0.25;
    @property({ group: G_INTRO, visible() { return this.useIntro; }, tooltip: "Độ dày viền trắng của khung, tỉ lệ cạnh ngắn của xe." })
    spotLine: number = 0.08;
    @property({ group: G_INTRO, visible() { return this.useIntro; }, tooltip: "Độ loang của quầng sáng trắng bên ngoài viền, tỉ lệ cạnh ngắn của xe (0 = không có quầng)." })
    spotGlow: number = 0.5;
    @property({ group: G_INTRO, visible() { return this.useIntro; }, range: [0, 1, 0.05], slide: true, tooltip: "Độ sáng của quầng trắng ngoài viền (0 = tắt, 1 = trắng đặc)." })
    spotGlowAlpha: number = 0.6;
    @property({ group: G_INTRO, visible() { return this.useIntro; }, type: [Node], tooltip: "Node UI (canvas UICam, luôn vẽ đè lên màn tối) cần trông như nằm DƯỚI màn tối trong lúc intro, vd banner.\nTrong intro được phủ lớp đen cùng độ tối với Black, intro tắt thì lớp phủ mờ dần đi." })
    introDimNodes: Node[] = [];
    introSpot: Node = null;

    // lớp phủ đen (không lưu vào scene) đang dùng cho từng node introDimNodes
    introDimOverlays: Map<Node, Node> = new Map();

    // màu gốc của ảnh / chữ trong UI/Bindable (logo, icon, nút Install...) đang bị làm tối lúc intro (rỗng = không làm tối)
    introTints: Map<UIRenderer, { color: Color, outline: Color, shadow: Color }> = new Map();
    introTintTween: Tween<any> = null;

    // UICam luôn vẽ đè lên màn tối nên phải làm tối riêng. Không phủ tấm đen vì logo / nút có viền trong suốt sẽ lộ ô vuông.
    // Làm tối màu ảnh / chữ: màu x (1 - độ đậm của Black) = đúng bằng nằm dưới tấm đen đó. dim = false: sáng lại dần trong time giây
    tintIntroUI(dim: boolean, time = 0) {
        const alpha = (this.getIntroBlack()?.getComponent(Sprite)?.color.a ?? 213) / 255;
        const apply = (k: number) => {
            const m = 1 - alpha * k;
            const mul = (c: Color) => new Color(c.r * m, c.g * m, c.b * m, c.a);
            this.introTints.forEach((o, r) => {
                if(!r?.isValid) return;
                r.color = mul(o.color);
                if(r instanceof Label) { r.outlineColor = mul(o.outline); r.shadowColor = mul(o.shadow); }
            });
        };
        if(dim) {
            this.introTintTween?.stop();
            this.introTintTween = null;
            // tính cả node đang tắt (UI dọc / ngang), bỏ node đã có lớp phủ riêng (introDimNodes)
            ui?.node.getChildByName("Bindable")?.getComponentsInChildren(UIRenderer).forEach(r => {
                if(this.introTints.has(r) || this.introDimNodes.some(n => n?.isValid && (r.node == n || r.node.isChildOf(n)))) return;
                const l = r instanceof Label ? r : null;
                this.introTints.set(r, { color: r.color.clone(), outline: l?.outlineColor.clone(), shadow: l?.shadowColor.clone() });
            });
            apply(1);
            return;
        }
        if(!this.introTints.size || this.introTintTween) return;
        const done = () => { apply(0); this.introTints.clear(); this.introTintTween = null; };
        if(time <= 0) { done(); return; }
        const s = { k: 1 };
        this.introTintTween = tween(s).to(time, { k: 0 }, { onUpdate: () => apply(s.k) }).call(done).start();
    }

    // phủ / gỡ lớp đen lên các node introDimNodes. Phủ đen cùng màu + độ đậm với Black (không giảm opacity của node,
    // vì giảm opacity làm node trong suốt, lộ cảnh phía sau -> trông bạc màu thay vì tối đều như các vật khác).
    // dim = true: phủ ngay, vừa khít khung bao các UITransform đang bật của node; false: mờ dần lớp phủ trong time giây
    dimIntroUI(dim: boolean, time = 0) {
        this.tintIntroUI(dim, time);
        const bs = this.getIntroBlack()?.getComponent(Sprite);
        this.introDimNodes.forEach(n => {
            if(!n?.isValid) return;
            let ov = this.introDimOverlays.get(n);
            if(!dim) {
                if(!ov?.isValid || !ov.active) return;
                const op = ov.getComponent(UIOpacity);
                Tween.stopAllByTarget(op);
                if(time > 0) tween(op).to(time, { opacity: 0 }).call(() => { ov.active = false; }).start();
                else ov.active = false;
                return;
            }
            if(!ov?.isValid) {
                ov = new Node("IntroDim");
                ov._objFlags |= CCObject.Flags.DontSave;
                ov.addComponent(UITransform);
                const sp = ov.addComponent(Sprite);
                sp.sizeMode = Sprite.SizeMode.CUSTOM;
                sp.trim = false;
                ov.addComponent(UIOpacity);
                this.introDimOverlays.set(n, ov);
            }
            ov.layer = n.layer;
            ov.parent = n;
            ov.setSiblingIndex(n.children.length - 1);   // vẽ sau cùng trong node -> đè lên mọi thứ của node
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            n.getComponentsInChildren(UITransform).forEach(u => {
                // chỉ đo node thật sự vẽ (Sprite / Label...), bỏ node rỗng chỉ có UITransform (vd Banner 100x100) kẻo khung phình to
                if(u.node === ov || !u.node.activeInHierarchy || !u.node.getComponent(UIRenderer)) return;
                const r = u.getBoundingBoxToWorld();
                x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
                x1 = Math.max(x1, r.x + r.width); y1 = Math.max(y1, r.y + r.height);
            });
            if(!isFinite(x0)) { ov.active = false; return; }
            ov.active = true;
            ov.setWorldScale(1, 1, 1);
            ov.setWorldPosition((x0 + x1) / 2, (y0 + y1) / 2, n.worldPosition.z);
            ov.getComponent(UITransform).setContentSize(x1 - x0, y1 - y0);
            const sp = ov.getComponent(Sprite);
            sp.spriteFrame = bs?.spriteFrame ?? sp.spriteFrame;
            sp.color = bs ? bs.color.clone() : new Color(0, 0, 0, 213);
            const op = ov.getComponent(UIOpacity);
            Tween.stopAllByTarget(op);
            op.opacity = 255;
        });
    }

    getIntroBlack(): Node {
        return ui?.wCamera?.node.parent?.getChildByPath("Scenes/UI/Black");
    }

    // Texture khung: hx/hy = nửa kích thước lỗ, ex/ey = nửa kích thước cả texture (world units).
    // Trong lỗ alpha 0 → viền trắng → quầng trắng mờ dần → mép texture tối đúng bằng Black (darkA)
    // để nối liền với 4 mảng tối xung quanh.
    makeSpotFrame(hx: number, hy: number, ex: number, ey: number, r: number, line: number, glow: number, darkA: number): SpriteFrame {
        const ppu = 256 / (Math.max(ex, ey) * 2);
        const tw = Math.ceil(ex * 2 * ppu), th = Math.ceil(ey * 2 * ppu);
        const aa = 1 / ppu;
        const data = new Uint8Array(tw * th * 4);
        const smooth = (e0: number, e1: number, x: number) => {
            let t = misc.clampf((x - e0) / (e1 - e0), 0, 1);
            return t * t * (3 - 2 * t);
        };
        for(let y = 0; y < th; y++) {
            for(let x = 0; x < tw; x++) {
                let px = ((x + 0.5) / tw - 0.5) * ex * 2;
                let py = ((y + 0.5) / th - 0.5) * ey * 2;
                // khoảng cách có dấu tới hình chữ nhật bo góc
                let qx = Math.abs(px) - (hx - r), qy = Math.abs(py) - (hy - r);
                let sd = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;

                let lineA = smooth(-aa, 0, sd) * (1 - smooth(line, line + aa, sd));
                let gt = misc.clampf((sd - line) / glow, 0, 1);
                let glowA = sd > line ? (1 - gt) * (1 - gt) * this.spotGlowAlpha : 0;
                let g = Math.max(lineA, glowA);
                let d = darkA * smooth(0, line + glow, sd);
                let a = g + d * (1 - g);
                let i = (y * tw + x) * 4;
                let c = a > 0 ? Math.round(g / a * 255) : 255;
                data[i] = data[i + 1] = data[i + 2] = c;
                data[i + 3] = Math.round(a * 255);
            }
        }
        const tex = new Texture2D();
        tex.reset({ width: tw, height: th, format: Texture2D.PixelFormat.RGBA8888 });
        tex.uploadData(data);
        const sf = new SpriteFrame();
        sf.texture = tex;
        return sf;
    }

    createIntroSpot() {
        const bus = this.introBus;
        const black = this.getIntroBlack();
        const cam = ui?.wCamera;
        const blackSprite = black?.getComponent(Sprite);
        if(!bus || !black || !cam || !blackSprite || !black.activeInHierarchy) return;

        let min = v2(Infinity, Infinity), max = v2(-Infinity, -Infinity);
        bus.getComponentsInChildren(MeshRenderer).forEach(mr => {
            const b = mr.model?.worldBounds;
            if(!b) return;
            min.x = Math.min(min.x, b.center.x - b.halfExtents.x);
            min.y = Math.min(min.y, b.center.y - b.halfExtents.y);
            max.x = Math.max(max.x, b.center.x + b.halfExtents.x);
            max.y = Math.max(max.y, b.center.y + b.halfExtents.y);
        });
        if(!isFinite(min.x)) return;
        const cx = (min.x + max.x) / 2, cy = (min.y + max.y) / 2;
        const s = Math.min(max.x - min.x, max.y - min.y);
        const pad = s * this.spotPadding, line = s * this.spotLine, glow = s * this.spotGlow;
        const hx = (max.x - min.x) / 2 + pad, hy = (max.y - min.y) / 2 + pad;
        const ex = hx + line + glow, ey = hy + line + glow;

        // Vùng cần phủ tối: rộng gấp đôi vùng camera nhìn thấy cho chắc
        const vs = view.getVisibleSize();
        const halfH = cam.orthoHeight * 2, halfW = halfH * vs.width / vs.height;
        const cp = cam.node.worldPosition;
        const L = Math.min(cp.x - halfW, cx - ex), R = Math.max(cp.x + halfW, cx + ex);
        const B = Math.min(cp.y - halfH, cy - ey), T = Math.max(cp.y + halfH, cy + ey);

        // root đặt ở gốc toạ độ world, scale 1 → toạ độ local của các mảng chính là toạ độ world
        const root = new Node("IntroSpot");
        root.layer = black.layer;
        black.addChild(root);
        root.setWorldPosition(0, 0, black.worldPosition.z);
        root.setWorldRotation(Quat.IDENTITY);
        root.setWorldScale(1, 1, 1);
        const piece = (frame: SpriteFrame, col: Color, x0: number, y0: number, x1: number, y1: number) => {
            if(x1 <= x0 || y1 <= y0) return;
            const n = new Node("Piece");
            n.layer = black.layer;
            root.addChild(n);
            n.addComponent(UITransform).setContentSize(x1 - x0, y1 - y0);
            const sp = n.addComponent(Sprite);
            sp.customMaterial = blackSprite.customMaterial;
            sp.sizeMode = Sprite.SizeMode.CUSTOM;
            sp.trim = false;
            sp.spriteFrame = frame;
            sp.color = col;
            n.setPosition((x0 + x1) / 2, (y0 + y1) / 2, 0);
        };
        const dark = blackSprite.color;
        piece(this.makeSpotFrame(hx, hy, ex, ey, s * this.spotCorner, line, glow, dark.a / 255),
            Color.WHITE, cx - ex, cy - ey, cx + ex, cy + ey);
        piece(blackSprite.spriteFrame, dark, L, cy + ey, R, T);
        piece(blackSprite.spriteFrame, dark, L, B, R, cy - ey);
        piece(blackSprite.spriteFrame, dark, L, cy - ey, cx - ex, cy + ey);
        piece(blackSprite.spriteFrame, dark, cx + ex, cy - ey, R, cy + ey);
        blackSprite.enabled = false;
        this.introSpot = root;
    }

    autoEndIntro() {
        if(!this.introBus) return;
        const black = this.getIntroBlack();
        if(!black || !black.active) { this.endIntro(); return; }
        const op = black.getComponent(UIOpacity) ?? black.addComponent(UIOpacity);
        this.dimIntroUI(false, 0.3);
        tween(op).to(0.3, { opacity: 0 }).call(() => {
            black.active = false;
            op.opacity = 255;
            this.endIntro();
        }).start();
    }

    // HighCam vẽ layer UI_3D (tay hướng dẫn) đè lên màn tối — phải trùng WCam (vị trí, xoay,
    // ortho/fov, near/far) thì tay mới chỉ đúng xe. Chép lại mỗi frame để chỉnh/dời WCam
    // (scene hoặc responsive) không phải sửa tay HighCam theo.
    highCam: Camera = null;
    syncHighCam() {
        let w = ui?.wCamera;
        if(!w) return;
        if(!this.highCam) this.highCam = w.node.parent?.getChildByName("HighCam")?.getComponent(Camera);
        let h = this.highCam;
        if(!h) return;
        h.node.setWorldPosition(w.node.worldPosition);
        h.node.setWorldRotation(w.node.worldRotation);
        h.projection = w.projection;
        h.orthoHeight = w.orthoHeight;
        h.fov = w.fov;
        h.near = w.near;
        h.far = w.far;
    }

    lateUpdate() {
        if(!EDITOR_NOT_IN_PREVIEW) this.syncHighCam();
    }

    endIntro() {
        if(!this.introBus) return;
        this.introBus = null;
        // kết thúc sớm (chạm lần đầu) cũng trả lại độ sáng cho node UI đã làm mờ
        this.dimIntroUI(false, 0.3);
        const root = this.introSpot;
        this.introSpot = null;
        if(root?.isValid) {
            const blackSprite = root.parent?.getComponent(Sprite);
            if(blackSprite) blackSprite.enabled = true;
            root.children[0]?.getComponent(Sprite)?.spriteFrame?.texture?.destroy();
            root.destroy();
        }
    }

    checkTut() {
        ui?.offHand();
        this.tutTween?.stop();

        let delay = this.taps[0] ? 0 : this.tutTime;
        delay = this.tutTime;
        this.tutTween = tween({})
        .delay(delay)
        .call(() => this.tut())
        // .start();
    }

    tut() {
        ui?.offHand();
        if(!this.useHand) return;
        if(this.taps[0]) {
            ui?.handTap(this.taps[0]);
            return;
        } else {
        }
        let activeColor: number[] = [];
        this.outsideHumans = this.getFrontHumans();
        this.outsideHumans.forEach(h => {
            if(!activeColor.includes(h.color)) activeColor.push(h.color);
        })
        let activeBuses = this.buses.filter(b => b.obstascles.length == 0 
        && activeColor.includes(b.color));
        activeBuses = Ulis.shuffleArray(activeBuses);
        if(activeBuses[0]) ui?.handTap(activeBuses[0].node);
    }

    
    onTutBus(box: Bus) {
        this.taps = this.taps.filter(t => t != box.node);
        this.checkTut();

        this.count++;
        this.progress = this.count / this.totalChallenge * 100;
        ui.onProgress(this.progress);
        if(this.count >= this.clicksToStore || this.progress >= 100) {
            this.offTouch();
            ui.bindingToStore();
        }
    }

    iHuman(v: Vec2) {
        if(!this.humanMatrix[v.x]) return null;
        return this.humanMatrix[v.x][v.y];
    }


    // nhóm người đứng riêng của xe Group Bus Type (vd FireCar), component trên cùng node, tự thêm nếu thiếu
    group: HumanGroup = null;

    // xe có nhóm khách đứng riêng: không lấy người từ ring, không tính vào row data
    isGroupBus(b: Bus) {
        return !!this.group?.isGroupBus(b);
    }

    onLoad() {
        gm = this;
        this.group = this.getComponent(HumanGroup) ?? this.addComponent(HumanGroup);
        this.group.g = this;
    }

    firstMove() {
        if(this.first) {
            this.first = false;
            // Dọn vùng sáng intro cùng lúc UI tắt Black (firstOffTime, sau 1s trong UI.firstMove)
            setTimeout(() => this.endIntro(), 1000);
            sm.playBgMusic();
            ui.firstMove();
            AppLovinAnalytics.challengeStarted();
        }
    }

    start() {
        this.init();      
    }

    onNative() {
        this.clicksToStore = 9999;
        ui?.onNative();
        sm?.onNative();
    }

    init() {
        if(!EDITOR_NOT_IN_PREVIEW) {
            this.node.eulerAngles = v3(this.findMap()?.tilt ?? -30, 0, 0);
        }
        this.initLayers();
        if(!EDITOR_NOT_IN_PREVIEW) this.applyMapCamera();
        this.initTouch();
        this.initMats();
        this.initSlots();
        
        if (!sys.isNative) {
            } else {
            this.onNative();
        }
        // Dựng xe TRƯỚC ring: số row mỗi màu phải khớp đúng sức chứa xe màu đó (fitRowsToBuses).
        this.initBuses();
        this.totalChallenge = this.buses.length;
        this.group.init();
        this.initRowData();
        this.initRing();

        // this.initBusesAvailable();

        console.log("Total human", this.humans.length);
        console.log("Total buses", this.totalChallenge);
        
        
        
        if(!EDITOR_NOT_IN_PREVIEW) {
            this.initTaps();
            this.initBusImpostor();
            setTimeout(() => {
                // anim "Human" chỉ làm sprite 2D nhún -> không dùng sprite 2D thì không chạy (đỡ 448 anim mỗi frame)
                if(this.human2D) this.humans.forEach(h => {
                    let st = h.am?.getState("Human");
                    if(!st) return;
                    st.speed = 1 + (Math.random() - 0.5) * 2 * 0.2;
                    st.play();
                    // sprite đang ẩn (đã chuyển sang model 3D) -> dừng ngay, set2D(true) cho chạy tiếp
                    if(!h.sprite?.node.activeInHierarchy) st.pause();
                })
            }, 0);
            this.buses.forEach((b, i) => {
                if(!ObstacleData[i]) return;
                b.obstascles = ObstacleData[i].map(i => this.buses[i]?.node).filter(n => n);
                b.obstascles.forEach(c => {
                    let bus = c.getComponent(Bus);
                    if(!bus.blockeds.includes(b.node)) bus.blockeds.push(b.node);
                });
            })
        }
        this.schedule(this.checkBuses, 0.5);
    }

    score: number = 0;

    @property
    private _useBrain: boolean = true;
    @property({ group: G_STORE, tooltip: "Dùng ô Brain (điểm IQ) hay không.\n- Bật: hiện ô Brain; mỗi xe đầy khách bay số +Amount từ xe vào ô và cộng điểm.\n- Tắt: ẩn cả node Brain, không bay số +Amount nữa.\nĐổi trong editor là node Brain bật / tắt theo luôn, nhớ lưu scene." })
    get useBrain() { return this._useBrain; }
    set useBrain(v: boolean) {
        this._useBrain = v;
        this.applyBrain();
    }

    // bật / tắt node Brain theo useBrain. Bật lại thì hiện cả ô (node con), trừ node mẫu của pool (Score) luôn để tắt
    applyBrain() {
        const brain = this.brain ?? this.node.getChildByName("Brain");
        if(!brain) return;
        brain.active = this._useBrain;
        if(this._useBrain) brain.children.forEach(c => { if(!c.getComponent(PoolMember)) c.active = true; });
    }

    @property({ group: G_STORE, tooltip: "Số IQ cộng thêm mỗi khi 1 xe đầy khách (cũng là số bay lên từ xe vào ô Brain)." })
    amount: number = 2;
    @property({ group: G_STORE, tooltip: "Chữ đứng trước số điểm trong ô Brain (ô không có hình bộ não thì ghi rõ là IQ).\nVD 'IQ = ' -> hiện 'IQ = 8'. Để trống = chỉ hiện số." })
    scorePrefix: string = "IQ = ";
    setScore() {
        this.score += this.amount;
        this.showScore();
    }

    // hiện điểm trong ô Brain kèm tiền tố (scorePrefix)
    showScore() {
        if(this.brainText) this.brainText.string = this.scorePrefix + this.score;
    }

    initLayers() {
        this.mat = this.node.getChildByName("Material");
        this.human = this.node.getChildByName("Human");
        this.bus = this.node.getChildByName("Bus");
        this.touch = this.node.getChildByName("Touch");
        this.slot = this.node.getChildByName("Slot");
        this.bound = this.node.getChildByName("Bound").getComponent(Bound);
        this.bound.init();
        this.sand = this.node.getChildByName("Sand");
        this.brain = this.node.getChildByName("Brain");
        this.brainText = this.brain.getComponentInChildren(Label);
        this.applyBrain();
        this.showScore();
        this.linear = this.node.getChildByName("Linear");
        this.map = this.findMap();
        if(!this.map) console.warn("Game: không có map (GameMap) nào đang bật dưới Linear — chọn map ở MapManager");
        // Batcher2D vẽ các RenderRoot2D theo siblingIndex CỤC BỘ. Scenes/UI (chứa "Black", material
        // 2D.mtl có depthWrite, z=10) có index 1, Linear index 9 → Black vẽ trước, ghi depth phủ màn,
        // road Graphics (depth test) vẽ sau bị loại hết → mất đường khi hiện màn đen. Đưa Linear lên
        // index 0 để road vẽ trước Black, bị phủ mờ như phần còn lại.
        if(!EDITOR_NOT_IN_PREVIEW) {
            this.linear.setSiblingIndex(0);
            director.root.batcher2D.sortScreens();
        }
        if(!EDITOR_NOT_IN_PREVIEW) this.node.getChildByName("Test").active = false;
    }

    // map đang dùng = GameMap đang bật dưới Linear (MapManager tạo instance prefab Map_* ở đây)
    findMap(): GameMap {
        let linear = this.node.getChildByName("Linear");
        return linear?.getComponentsInChildren(GameMap).find(m => m.enabledInHierarchy) ?? null;
    }

    // điểm wpos có nằm trong màn hình (WCam) không, đúng với mọi tỉ lệ màn hình
    isOnScreen(wpos: Vec3): boolean {
        let cam = ui?.wCamera;
        if(!cam?.camera) return true;
        let p = cam.worldToScreen(wpos, v3());
        return p.x >= 0 && p.x <= cam.camera.width && p.y >= 0 && p.y <= cam.camera.height;
    }

    // map bật overrideCamera: đặt WCam theo map (HighCam tự chép theo WCam mỗi frame — syncHighCam)
    applyMapCamera() {
        let cam = ui?.wCamera;
        if(!this.map?.overrideCamera || !cam) return;
        let p = cam.node.position;
        cam.node.setPosition(p.x, this.map.cameraY, p.z);
        cam.orthoHeight = this.map.orthoHeight;
    }

    // editor: MapManager vừa đổi map -> bỏ người của map cũ rồi dựng lại người theo đường của map mới
    refreshMap() {
        if(!this.linear?.isValid) return;
        let road = this.line3DRing;
        if(road?.isValid) road.node.off(Line3DRing.REBUILT, this.onRingRebuilt, this);
        this.offHolePath();
        if(this.ringContainer?.isValid) this.ringContainer.destroy();
        this.ringContainer = null;
        this.clearFeederRing();
        this.map = this.findMap();
        this.ringProgress = 0;
        this.initRowData();
        this.initRing();
    }

    chosenColors: Color[] = [];
    initSand() {

        // this.colors = Colors.map(c => color().fromHEX(c));
        const chosenColors = [
            ColorType.White,
            ColorType.Gray,
            ColorType.Black,
            ColorType.LightYellow,
            ColorType.Orange,
            ColorType.LightBrown,
            ColorType.Brown,
            ColorType.Red,
            ColorType.DarkRed,
            ColorType.LightPink,
            ColorType.Pink,
            ColorType.LightBlue,
            ColorType.Blue,
            ColorType.LightPurple,
            ColorType.Purple,
            ColorType.Lemon,
            ColorType.Green,
            ColorType.DarkGreen,
            ColorType.Skin,
            ColorType.Cyan,
            ColorType.LightCyan,
            ColorType.Yellow,
        ];
    
        this.chosenColors = this.colors.filter(
            (c, i) => chosenColors.indexOf(i) !== -1,
        );

        let ref = this.sand.getComponentInChildren(Sprite);
        let tex = ref.spriteFrame.texture as Texture2D;
        let image = tex.image;
        let h = tex.height;
        let w = tex.width;
        
        let refData = readImagePixels(image);
        let data = [];

        this.tData = new Uint8Array(this.humanSize.x * this.humanSize.y * 4);
        let dt = 0.5;
        for (let i = 0; i < this.humanSize.x; i++) {
            for (let j = 0; j < this.humanSize.y; j++) {
                let x = (((i + dt) / this.humanSize.x) * w) | 0;
                let y = (((this.humanSize.y - 1 - j + dt) / this.humanSize.y) * h) | 0;
                // console.log(x, y);
                
                let col = getPixel(x, y, w, refData);
                
                let isTransparent = col.a === 0;        
        
                let rs = findNearestColor(col, [...this.chosenColors]);
                col = rs.color.clone();
                let cIndex = this.colors.indexOf(rs.color);
                
                if(isTransparent) {
                    col.a = 0;
                } else {
                    data.push([i, j, cIndex]);
                }

                let index = this.idx(i, (this.humanSize.y - 1 - j), this.humanSize.x, this.humanSize.y) * 4;
                this.tData[index + 0] = col.r;
                this.tData[index + 1] = col.g;
                this.tData[index + 2] = col.b;
                this.tData[index + 3] = col.a;

            }
        }
        this.data = data;
        
    }

    idx(x: number, y: number, w: number, h: number) {
        return y * w + x;
    }

    initMats() {
        
        let mats = this.mat.getComponentsInChildren(Mats);
        // mats[1].lineWidth = 1;
        // mats[1].brightness = -10/255;
        // // mats[1].sat = 1.5;
        // mats[0].brightness = -20/255;
        mats[0].init(this.getBusColors());
        mats.slice(1).forEach((m) => {
            m.init(this.colors);
        });
        this.boxMats = mats[0].mats;
        this.humanMats = mats[1].mats;
        // let colors = this.colors.map((c) => "#" + c.toHEX());
        // console.log(JSON.stringify(colors));
        
    }

    getBusData() {
        
    }

    initBusesAvailable() {
        this.buses = this.bus.getComponentsInChildren(Bus);
        let buses = [];
        this.buses.forEach((bus) => {
            // bus.init(ColorType.Red);
            bus.init(null);
            if(!EDITOR_NOT_IN_PREVIEW) {
                let b = instantiate(bus.node);
                b.parent = bus.node.parent;
                b.name = bus.node.name;
                let comp = b.getComponent(Bus);
                comp.init(null);
                buses.push(comp);
                bus.node.destroy();
            } else {
                buses.push(bus);
            }
        });
        this.buses = buses;
    }
    initBuses() {
        // this.bus.destroyAllChildren();
        this.buses = [];
        let buses = this.bus.getComponentsInChildren(Bus);
        let typeBuses: Bus[][] = [];
        let used = new Set<Bus>();   // xe có sẵn trong scene đã được dùng lại
        let max = 999;
        let data = BusData.slice(0, max);
        let c = this.getBoundsCenter(data.map(d => v3(d[2] * this.disMul.x, d[3] * this.disMul.y, 0)));
        data.forEach((data, i) => {
            let type = data[0] + PoolType.Bus;
            let iColor = data[1];
            // if(iColor == ColorType.Skin) {
            //     iColor = ColorType.LightYellow;
            // }
            let x = data[2];
            let y = data[3];
            let angle = data[4];
            let scale = this._busScale * (data[5] ?? 1);   // cột 6 (có thể không có) = cỡ riêng của xe

            // if(y * this.disMul < -8 ) return;

            if(!typeBuses[type]) {
                typeBuses[type] = buses.filter(b => b.type == type);
            }

            // console.log(type, x, y, angle);
            
            let bus = typeBuses[type].pop();
            if(bus) used.add(bus);
            if(!bus) bus = pm.spawnType<Bus>(type);
            bus.node.parent = this.bus;
            bus.node.name = PoolType[type] + "_" + i;
            // console.log(bus.node.name);
            
            bus.node.eulerAngles = v3(0, 0, angle);
            bus.node.setPosition(
                c.x + (x * this.disMul.x - c.x) * this._busSpacing.x,
                c.y + (y * this.disMul.y - c.y) * this._busSpacing.y, 0);
            bus.node.setScale(scale, scale, scale);
            bus.node._objFlags = 
            // CCObject.Flags.DontSave 
            // | CCObject.Flags.HideInHierarchy; 
            0;
            bus.init(iColor);
            
            if(!EDITOR_NOT_IN_PREVIEW) {
                let b = instantiate(bus.node);
                b.parent = bus.node.parent;
                b.name = bus.node.name;
                let comp = b.getComponent(Bus);
                comp.init(null);
                this.buses.push(comp);
                bus.node.destroy();
            } else {
                this.buses.push(bus);
            }

        })
        // Xe có sẵn trong scene mà BusData không dùng tới (kể cả kiểu xe không có trong data):
        // gỡ khỏi cây node trước rồi mới destroy — trong editor chỉ destroy thì node vẫn nằm lại
        // scene (hiện xe đỏ mặc định với nhãn "?" chồng lên map mới).
        buses.forEach((bus) => {
            if(used.has(bus) || !bus.isValid) return;
            bus.node.removeFromParent();
            bus.node.destroy();
        })
    }

    initSlots() {
        // slot nào tắt node trong scene thì không dùng
        this.slots = this.getComponentsInChildren(Slot).filter(s => s.node.activeInHierarchy);
        this.slots.forEach((slot) => {
            slot.init();
        });
    }


    validOffset() {
        let dt = v3(- this.humanSize.x / 2 + 0.5, - this.humanSize.y / 2 + 0.5);
        dt.y = 0.5;
        return dt;
    }

    
    initFullHuman() {
        let parent = this.human;
        let hs = parent.getComponentsInChildren(Human);
        for (let j = 0; j < this.humanSize.y; j++) {
            for (let i = 0; i < this.humanSize.x; i++) {
                let human = hs.pop();
                if(!human) human = pm.spawnType<Human>(PoolType.Human);
                let iColor = ColorType.White;
                human.init(iColor, v2(i, j));
                human.node.parent = parent;
                human.node.position = this.getPos(v2(i, j));
                human.node._objFlags = CCObject.Flags.DontSave 
                | CCObject.Flags.HideInHierarchy;
                this.humans.push(human);
                // this.map.set(iColor, this.map.get(iColor) + 1);
                if(!this.colorHumans[human.color]) {
                    this.colorHumans[human.color] = [];
                }
                this.colorHumans[human.color].push(human);
                if(!this.humanMatrix[i]) {
                    this.humanMatrix[i] = [];
                }
                this.humanMatrix[i][j] = human;
            }
        }
        hs.forEach(h => h.node.destroy());
    }
    
    initHuman() {
        let parent = this.human;
        let hs = parent.getComponentsInChildren(Human);
        let data: number[][] = this.data;
        for (let j = this.humanSize.y - 1; j >= 0 ; j--) {
        // for (let j = 0; j < this.humanSize.y ; j++) {
            for (let i = 0; i < this.humanSize.x; i++) {

                let item = data.find((item) => item[0] == i && item[1] == j)
                if(!item) {
                    this.empties.push(v2(i, j));
                    continue;
                }
                
                let human = hs.pop();
                if(!human) human = pm.spawnType<Human>(PoolType.Human);
                let iColor = item[2];
                human.init(iColor, v2(i, j));
                human.node.parent = parent;
                let p = this.getPos(v2(i, j));
                p.z -= j*this.disHuman*0.1 + i * this.disHuman * 0.1/this.humanSize.x;
                human.node.position = p;
                human.node._objFlags = CCObject.Flags.DontSave 
                // | CCObject.Flags.HideInHierarchy;
                this.humans.push(human);
                if(!this.colorHumans[human.color]) {
                    this.colorHumans[human.color] = [];
                }
                this.colorHumans[human.color].push(human);
                if(!this.humanMatrix[i]) {
                    this.humanMatrix[i] = [];
                }
                this.humanMatrix[i][j] = human;
            }
        }
        hs.forEach(h => h.node.destroy());
        
    }


    // ---- Thứ tự row cho SpawnMode.Data ----

    // Mỗi phần tử trong `data` (LinearHumanData) giờ đại diện màu của CẢ 1 ROW (humanPerRow
    // người), không còn phải gom các phần tử cùng màu liền kề như trước — data giữ nguyên giá
    // trị/độ dài, chỉ khi áp dụng (spawn) mới nhân lên humanPerRow người mỗi entry.
    // Sắp lại thứ tự row: màu 0,1,...,n xoay vòng, mỗi màu rowsPerColor row liên tiếp. Giữ nguyên
    // số row của từng màu (phải khớp số ghế xe màu đó) — màu nào hết thì bỏ qua, lượt sau vẫn
    // đi tiếp các màu còn lại; phần lẻ (< rowsPerColor) của 1 màu được xếp nốt ở lượt cuối của nó.
    // Mỗi row = humanPerRow người, mỗi ghế xe (bus.seats) = humanPerRow người → số row màu c phải
    // đúng bằng tổng số ghế các xe màu c. Thừa là người không có xe lên, cứ chạy vòng trên ring
    // làm ring kín → thua chắc; thiếu là xe không bao giờ đầy → không thắng được. Cắt bớt row
    // thừa (giữ thứ tự) và bù row thiếu vào cuối để data luôn khớp với xe đang có.
    // Sắp row theo thứ tự xe MỞ ĐƯỢC: giả lập người chơi luôn chạm 1 xe không bị chặn
    // (ObstacleData[i] = các xe đang chặn xe i), ưu tiên màu lâu chưa dùng cho đa dạng. Row của
    // xe thứ k chỉ tới sau khi các xe trước nó đã có thể chạm → luôn có đường thắng. Tối đa
    // busOrderWindow xe xen kẽ cùng lúc, mỗi lượt rowsPerColor row → vẫn thành từng khối màu.
    orderRowsByBuses(): ColorType[] {
        let n = this.buses.length;
        let removed = new Set<number>();
        let lastUsed = new Map<ColorType, number>();
        let sequence: Bus[] = [];
        for(let step = 0; step < n; step++) {
            let free: number[] = [];
            for(let i = 0; i < n; i++) {
                if(removed.has(i)) continue;
                if((ObstacleData[i] || []).every(j => removed.has(j) || j >= n)) free.push(i);
            }
            // Đồ thị lỗi (vòng chặn nhau) thì lấy đại xe còn lại để không kẹt.
            if(free.length == 0) {
                for(let i = 0; i < n; i++) if(!removed.has(i)) free.push(i);
            }
            free.sort((a, b) => (lastUsed.get(this.buses[a].color) ?? -1) - (lastUsed.get(this.buses[b].color) ?? -1) || a - b);
            let pick = free[0];
            removed.add(pick);
            lastUsed.set(this.buses[pick].color, step);
            sequence.push(this.buses[pick]);
        }

        let block = Math.max(1, this.rowsPerColor);
        let window = Math.max(1, this.busOrderWindow);
        let active: { color: ColorType, left: number }[] = [];
        let result: ColorType[] = [];
        let next = 0;
        while(next < sequence.length || active.length > 0) {
            while(active.length < window && next < sequence.length) {
                let b = sequence[next++];
                if(this.isGroupBus(b)) continue;
                active.push({ color: b.color, left: b.seats.length });
            }
            let turn = [...active];
            turn.forEach(a => {
                let k = Math.min(block, a.left);
                for(let i = 0; i < k; i++) result.push(a.color);
                a.left -= k;
            });
            active = active.filter(a => a.left > 0);
        }
        return result;
    }

    fitRowsToBuses(data: ColorType[]): ColorType[] {
        let need = new Map<ColorType, number>();
        this.buses.forEach(b => { if(!this.isGroupBus(b)) need.set(b.color, (need.get(b.color) || 0) + b.seats.length); });
        let result: ColorType[] = [];
        let used = new Map<ColorType, number>();
        data.forEach(c => {
            let u = used.get(c) || 0;
            if(u < (need.get(c) || 0)) {
                result.push(c);
                used.set(c, u + 1);
            }
        });
        need.forEach((n, c) => {
            for(let i = used.get(c) || 0; i < n; i++) result.push(c);
        });
        if(result.length != data.length) {
            console.warn("Human rows không khớp sức chứa xe:", data.length, "->", result.length);
        }
        return result;
    }

    loopRowColors(data: ColorType[]): ColorType[] {
        if(this.rowsPerColor <= 0) return [...data];
        let remain = new Map<ColorType, number>();
        data.forEach(c => remain.set(c, (remain.get(c) || 0) + 1));
        let order = Array.from(remain.keys()).sort((a, b) => a - b);
        let result: ColorType[] = [];
        while(result.length < data.length) {
            order.forEach(c => {
                let n = Math.min(this.rowsPerColor, remain.get(c));
                for(let i = 0; i < n; i++) result.push(c);
                remain.set(c, remain.get(c) - n);
            });
        }
        return result;
    }

    // Thứ tự row cho SpawnMode.Data / map RingFeeder: khớp sức chứa xe rồi sắp theo rowOrder
    initRowData() {
        let rows = this.fitRowsToBuses(LinearHumanData);
        if(this.rowOrder == RowOrder.LoopColors) rows = this.loopRowColors(rows);
        else if(this.rowOrder == RowOrder.BusOrder) rows = this.orderRowsByBuses();
        if(this.isFeeder()) rows = this.placeStartPinkRows(rows);
        this.data = rows;
    }

    // ---- Ring xoắn ốc (Line3DRing) ----
    // Đường mở: row chạy từ đầu vào tới cuối đường, thu nhỏ rồi hiện lại ở đầu vào. Ring chia thành các ô
    // cách nhau ringRowSpacing, mỗi ô 1 row humanPerRow người đứng ngang cùng màu. Ô trống đi qua đầu vào
    // thì sinh row mới theo màu của ô (người vô hạn). Row đi qua lối ra mà cùng màu xe trong slot thì lên xe.

    ringContainer: Node = null;
    ringSlots: RingRow[] = [];
    // màu của từng ô (giữ cả khi ô trống) để cụm màu liền nhau không bị vỡ khi lấp lại
    ringSlotColors: number[] = [];
    // chiều dài 1 vòng = số ô * khoảng cách row
    ringLoop: number = 0;
    // quãng đường đã chạy, tăng dần theo ringSpeed — vị trí mỗi ô tính tuyệt đối từ index + giá trị này
    ringProgress: number = 0;
    ringScale: number = 1;
    // lối ra [đầu, cuối] tính theo quãng đường trên Line3DRing, null = không có
    ringExit: number[] = null;
    // Line3DRing SnakeLoop: nhiều lối ra, lối ra k dẫn tới slot k (this.slots[k])
    ringExits: RingExit[] = [];
    // scale gốc của từng người trên ring (fade nhân vào đây)
    humanBaseScale = new Map<Human, number>();
    // editor: hẹn giờ xếp lại người sau khi Line3DRing dựng lại (0 = không có)
    ringRelayoutTimer = 0;

    ringMode() {
        return !!this.map && !this.isFeeder() && !!this.line3DRing?.isValid && this.line3DRing.enabledInHierarchy;
    }

    // Line3DRing SnakeLoop: vòng khép kín (ringSlots = các ô cố định quay vòng mãi, không có điểm cuối)
    // + đường rắn là hàng chờ (snakeRows) chỉ đổ người vào khi có chỗ trống đi qua chỗ nhập vòng
    snakeMode() {
        return this.ringMode() && this.line3DRing.shape == RingShape.SnakeLoop;
    }

    // map HoleLine: hàng người kiểu Zuma tiến về hố, toàn bộ luật nằm trong HoleLine.ts
    holeLine: HoleLine = null;
    // đường Line2D của map HoleLine (null = map dùng Line3DRing)
    holePath: HolePath2D = null;

    // map HoleLine vẽ đường bằng Line2D: người nằm trong node gốc của map
    initHoleLine2D() {
        const root = this.map.node;
        this.holePath = new HolePath2D(this.map.holeLine2D, root);
        if(this.holePath.totalLength <= 0) return;
        this.initRingContainer(root);
        if(EDITOR_NOT_IN_PREVIEW) {
            this.offHolePath();
            this.map.holeLine2D.node.on(Line2D.REBUILT, this.onRingRebuilt, this);
        }
        this.holeLine = new HoleLine(this);
        this.holeLine.init();
    }

    offHolePath() {
        let line = this.map?.isValid ? this.map.holeLine2D : null;
        if(line?.isValid) line.node.off(Line2D.REBUILT, this.onRingRebuilt, this);
    }

    // node chứa người chạy trên đường, là con của parent
    initRingContainer(parent: Node) {
        let c = parent.getChildByName("RingHumans");
        if(!c) {
            c = new Node("RingHumans");
            c.parent = parent;
        }
        c._objFlags = CCObject.Flags.DontSave;
        c.children.slice().forEach(n => n.destroy());
        c.setPosition(0, 0, 0);
        c.setRotation(0, 0, 0, 1);
        // người trên ring cùng cỡ thế giới với người ở node Human (chỗ đi ra xe)
        this.ringScale = this.human.worldScale.x / parent.worldScale.x * this.ringHumanScale;
        c.setScale(this.ringScale, this.ringScale, this.ringScale);
        this.ringContainer = c;
    }

    initRing() {
        this.holeLine = null;
        this.holePath = null;
        this.ringSlots = [];
        this.ringSlotColors = [];
        this.snakeRows = [];
        this.snakeLastU = [];
        this.crowdBag = [];
        this.humans = [];
        this.colorHumans = [];
        this.humanBaseScale.clear();
        if(this.isFeeder()) {
            this.initFeederRing();
            return;
        }
        if(this.map?.kind == MapKind.HoleLine && this.map.holeLine2D?.isValid) {
            this.initHoleLine2D();
            return;
        }
        if(!this.ringMode()) return;
        const road = this.line3DRing;
        // bề ngang đường = đúng 1 hàng humanPerRow người (mỗi người chiếm ringLaneGap) + 2 gờ
        // SnakeLoop: thêm nửa làn cho đám đông đứng xô lệch không tràn ra ngoài mép đường
        road.width = (this.humanPerRow + (this.snakeMode() ? 0.6 : 0)) * this.ringLaneGap + 2 * road.rimWidth;
        road.rebuild();
        if(road.totalLength <= 0) return;
        this.initRingContainer(road.node);
        if(EDITOR_NOT_IN_PREVIEW) {
            road.node.off(Line3DRing.REBUILT, this.onRingRebuilt, this);
            road.node.on(Line3DRing.REBUILT, this.onRingRebuilt, this);
        }
        if(this.snakeMode()) {
            this.initSnakeRing();
            return;
        }
        if(this.map.kind == MapKind.HoleLine) {
            this.holeLine = new HoleLine(this);
            this.holeLine.init();
            return;
        }

        const sp = Math.max(0.05, this.ringRowSpacing);
        const count = Math.max(1, Math.floor(road.totalLength / sp));
        this.ringLoop = count * sp;
        this.ringProgress = 0;
        this.ringSlots = Array(count).fill(null);
        this.ringSlotColors = Array(count).fill(-1);
        this.exactSpawned = {};
        this.exactQuota = {};
        this.ringExit = road.getExitRange();
        this.ringExits = road.getExits();
        this.finishedKey = '';

        this.resetSpawnSequence();
        // ColorLoop: định sẵn màu cả vòng để chỗ nối vòng vẫn đúng thứ tự màu (không có cụm nhảy cóc)
        let planned = this.planLoopColors(count);
        // đổ sẵn từ ô gần cuối đường trở về đầu -> những màu chọn trước nằm gần lối ra hơn
        let fill = Math.round(count * Math.max(0, Math.min(1, this.ringPrefill)));
        for(let i = count - 1; i >= 0 && fill > 0; i--, fill--) {
            let row = this.spawnRingRow(i, planned ? this.ringSlotColors[i] : undefined);
            if(!row) break;
            this.ringSlotColors[i] = row.color;
        }
        // đổ sẵn đi từ ô cuối về ô 0 -> cụm dở dang nằm ở ô 0
        this.fixShortRuns(0);
        this.updateRing(0);
    }

    // ColorLoop: chia `count` ô thành đúng m vòng màu trọn vẹn (m * số màu cụm, mỗi cụm loopRowsMin..Max row,
    // độ dài ngẫu nhiên nhưng tổng vừa khít) rồi tô sẵn ringSlotColors -> đi hết vòng ring thứ tự màu vẫn liền
    // mạch, kể cả chỗ nối ô cuối -> ô 0. Ô trống lấp sau (prefill < 1) lấy đúng màu đã định của ô.
    // Không chia khít được (ít ô / khoảng Min..Max hẹp) thì trả false, giữ cách sinh cũ.
    planLoopColors(count: number): boolean {
        if(this.spawnMode != SpawnMode.ColorLoop || count <= 0) return false;
        let colors = this.levelColors().sort((a, b) => a - b);
        // màu weight = 0 bỏ khỏi vòng (trừ khi mọi màu đều 0)
        let weighted = colors.filter(c => this.weightOf(c) > 0);
        if(weighted.length) colors = weighted;
        let C = colors.length;
        if(!C) return false;
        // Weight >= 1: cụm dài ra (Min..Max nhân Weight). Weight < 1: cụm vẫn đủ Min..Max row, chỉ ít cụm hơn
        // (tổng row nhân Weight) -> không bao giờ có cụm ngắn hơn Loop Rows Min (trừ màu Exact có ít ghế hơn Min)
        let freq = colors.map(c => weighted.length ? Math.min(1, this.weightOf(c)) : 1);
        let [cLo, cHi] = [0, 1].map(t => colors.map(c => this.loopRunRange(c)[t]));
        // 1) tổng số row của từng màu trên ring: chia theo Weight (tần suất x độ dài cụm trung bình); màu Exact
        //    không vượt số ghế còn lại, và nếu phần ghế còn lại sau ring < Min thì lấy hết luôn (không để dư cụm lẻ)
        let share = colors.map((_, k) => freq[k] * (cLo[k] + cHi[k]) / 2);
        let quota = colors.map(c => this.isExact(c) ? Math.max(0, this.exactLeft(c)) : Infinity);
        let total = colors.map(() => 0);
        let open = colors.map((_, k) => true);
        let R = count;
        for(let changed = true; changed; ) {
            changed = false;
            let sum = share.reduce((a, w, k) => a + (open[k] ? w : 0), 0);
            for(let k = 0; k < C && sum > 0; k++) {
                if(!open[k] || quota[k] == Infinity) continue;
                let want = R * share[k] / sum;
                if(want >= quota[k] || quota[k] - want < cLo[k]) {
                    total[k] = quota[k]; open[k] = false; R -= quota[k]; changed = true;
                    break;
                }
            }
        }
        let openK = colors.map((_, k) => k).filter(k => open[k]);
        if(!openK.length) openK = colors.map((_, k) => k).filter(k => total[k] > 0); // mọi màu Exact đều thiếu ghế
        if(!openK.length) return false;
        let sumOpen = openK.reduce((a, k) => a + share[k], 0) || 1;
        let given = 0;
        openK.forEach(k => { let v = Math.floor(R * share[k] / sumOpen); total[k] += v; given += v; });
        for(let t = 0; given < R; t++, given++) total[openK[t % openK.length]]++;
        // 2) chia tổng của mỗi màu thành các cụm trong Min..Max (số cụm gần với độ dài trung bình nhất)
        let runs: { k: number, len: number, key: number }[] = [];
        colors.forEach((_, k) => {
            let T = total[k];
            if(T <= 0) return;
            let nMin = Math.max(1, Math.ceil(T / cHi[k])), nMax = Math.max(nMin, Math.floor(T / cLo[k]));
            let nr = Math.min(nMax, Math.max(nMin, Math.round(T / ((cLo[k] + cHi[k]) / 2))));
            let base = Math.floor(T / nr), lens = Array(nr).fill(base);
            for(let j = 0; j < T - base * nr; j++) lens[j]++;
            // xáo độ dài cho tự nhiên, giữ trong Min..Max
            for(let t = 0; t < nr * 3; t++) {
                let x = (Math.random() * nr) | 0, y = (Math.random() * nr) | 0;
                if(x != y && lens[x] > cLo[k] && lens[y] < cHi[k]) { lens[x]--; lens[y]++; }
            }
            lens.forEach((len, j) => runs.push({ k, len, key: (j + 0.5) / nr }));
        });
        // 3) rải đều các cụm của mọi màu dọc ring, cùng nhịp thì theo thứ tự màu; tránh 2 cụm liền nhau cùng màu
        runs.sort((a, b) => a.key - b.key || a.k - b.k);
        for(let j = 1; j <= runs.length; j++) {
            let prev = runs[j - 1], cur = runs[j % runs.length];
            if(prev.k != cur.k || j % runs.length == j - 1) continue;
            let s2 = runs.findIndex((r, t) => t > j && r.k != cur.k && runs[t - 1].k != r.k && (t + 1 >= runs.length || runs[t + 1].k != cur.k));
            if(s2 > 0 && j < runs.length) [runs[j], runs[s2]] = [runs[s2], runs[j]];
        }
        // giống thứ tự đổ sẵn cũ: từ ô cuối (gần lối ra) về ô 0
        let i = count - 1;
        runs.forEach(r => {
            for(let j = 0; j < r.len && i >= 0; j++, i--) this.ringSlotColors[i] = colors[r.k];
        });
        this.loopColor = colors[runs[runs.length - 1].k];
        this.loopRowsLeft = 0;
        return true;
    }

    // sinh 1 row mới ở ô i của ring, màu color (mặc định lấy màu kế tiếp trong chuỗi)
    spawnRingRow(i: number, color: number = undefined): RingRow {
        if(color === undefined) color = this.nextRowColor();
        if(color === undefined) return null;
        if(this.spawnMode == SpawnMode.ColorLoop && this.isExact(color)) this.fitExactRun(i, color);
        // ColorLoop + Exact: màu đã phát đủ số ghế thì đổi sang màu khác
        if(this.spawnMode == SpawnMode.ColorLoop && this.exactLeft(color) <= 0) {
            // chia lại cả cụm màu đó thành các cụm Loop Rows Min..Max của màu còn sinh được (không gộp hết vào
            // cụm bên cạnh -> cụm bên cạnh không bị dài quá Max)
            let ok = new Set(this.levelColors().filter(c => this.exactLeft(c) > 0
                && this.weightOf(c) > 0 && (!this.stopOn() || this.needColors().has(c))));
            let old = color;
            color = ok.size ? this.mergeDeadRun(i, old, ok) : undefined;
            if(color === undefined || color === old || this.exactLeft(color) <= 0) color = this.exactSubstitute(i);
            if(color === undefined) return null;
            this.ringSlotColors[i] = color;
        }
        if(this.isExact(color)) this.exactSpawned[color] = (this.exactSpawned[color] ?? 0) + 1;
        let row = this.makeRingRow(color, i);
        this.ringSlots[i] = row;
        return row;
    }

    // 1 row đủ humanPerRow người màu color
    makeRingRow(color: number, slotIndex: number): RingRow {
        let row = new RingRow();
        row.color = color;
        row.slotIndex = slotIndex;
        for(let k = 0; k < this.humanPerRow; k++) {
            let h = this.spawnRingHuman(color);
            if(!h) break;
            h.row = row;
            row.humans.push(h);
            row.lanes.push(k);
        }
        return row;
    }

    // 1 người mới trên ring (màu color), chưa gắn vào row
    spawnRingHuman(color: number): Human {
        let h = pm.spawnType<Human>(PoolType.Human);
        if(!h) return null;
        h.init(color, v2(), 0);
        // người trên vòng / hàng chờ luôn dùng anim baked -> bỏ node xương thừa cho nhẹ CPU
        if(!EDITOR_NOT_IN_PREVIEW) h.stripBones();
        h.node.parent = this.ringContainer;
        h.node._objFlags = CCObject.Flags.DontSave;
        this.humanBaseScale.set(h, h.node.scale.x);
        this.showHuman(h);
        h.setMoving(!EDITOR_NOT_IN_PREVIEW);
        this.humans.push(h);
        (this.colorHumans[color] = this.colorHumans[color] || []).push(h);
        return h;
    }

    showHuman(h: Human) {
        if(this.human2D) {
            h.set2D(true);
        } else {
            h.shadow.node.active = true;
            h.anim.node.active = true;
        }
    }

    // bỏ người khỏi danh sách humans / colorHumans
    dropHuman(h: Human) {
        let i = this.humans.indexOf(h);
        if(i >= 0) this.humans.splice(i, 1);
        let list = this.colorHumans[h.color];
        if(list && list.indexOf(h) >= 0) list.splice(list.indexOf(h), 1);
    }

    setHumanColor(h: Human, c: number) {
        if(!h?.isValid || h.color == c) return;
        let list = this.colorHumans[h.color];
        if(list && list.indexOf(h) >= 0) list.splice(list.indexOf(h), 1);
        h.color = c;
        (this.colorHumans[c] = this.colorHumans[c] || []).push(h);
    }

    // row bị xe lấy dở (xe còn ít chỗ hơn 1 row) -> lúc quay vòng qua đầu vào thì bù đủ người vào các làn trống
    topUpRingRow(row: RingRow) {
        for(let lane = 0; lane < this.humanPerRow && row.humans.length < this.humanPerRow; lane++) {
            if(row.lanes.includes(lane)) continue;
            let h = this.spawnRingHuman(row.color);
            if(!h) break;
            h.node.setScale(0, 0, 0);
            h.row = row;
            row.humans.push(h);
            row.lanes.push(lane);
        }
    }

    // ---- màu row theo màu xe ----

    // ColorLoop: màu của cụm row đang phát và số row còn lại của cụm
    loopColor: number = -1;
    loopRowsLeft: number = 0;
    // ColorLoop: lượt tích luỹ của màu Weight < 1 (đủ 1 mới ra 1 cụm)
    loopCredit: { [c: number]: number } = {};

    // màu cho 1 row mới: Data = lấy lần lượt trong data (hết thì lấp theo fillMode), ColorLoop = theo màu các xe
    nextRowColor(): number {
        if(this.spawnMode == SpawnMode.ColorLoop) return this.nextLoopColor();
        let c = this.data.shift();
        if(c === undefined) c = this.fillColor();
        return c;
    }

    // bắt đầu lại chuỗi màu ColorLoop từ đầu
    resetSpawnSequence() {
        this.loopColor = -1;
        this.loopRowsLeft = 0;
        this.loopCredit = {};
    }

    // mọi xe chưa chạy khỏi map: còn ở bãi (this.buses) + đang chạy vào / đỗ ở slot (bị bỏ khỏi this.buses lúc rời bãi)
    activeBuses(): Bus[] {
        // bỏ xe có nhóm khách riêng (HumanGroup): không cần người trên ring
        let list = this.buses.filter(b => b?.isValid && !this.isGroupBus(b));
        this.slots.forEach(s => { let b = s.bus; if(b?.isValid && !this.isGroupBus(b) && !list.includes(b)) list.push(b); });
        return list;
    }

    // các màu xe có trong màn (theo BusData, dùng được cả lúc xe chưa dựng)
    levelColors(): number[] {
        let groupType = this.group?.separate ? this.group.busType - PoolType.Bus : -1;
        return Array.from(new Set(BusData.filter(d => d[0] != groupType).map(d => d[1] as number)));
    }

    // màu cho 1 row mới theo ColorLoop: hết cụm (hoặc màu không còn xe nhận) thì sang màu kế tiếp
    // trong các màu xe (tăng dần theo index màu), qua màu lớn nhất thì vòng về màu nhỏ nhất
    nextLoopColor(): number {
        // recolorFinished tắt: quay đều mọi màu có trong màn (kể cả màu đã hết xe)
        let colors = (this.recolorFinished || this.stopOn())
            ? Array.from(new Set(this.activeBuses().filter(b => b.remain > 0).map(b => b.color as number)))
            : this.levelColors();
        // lúc dựng ring đầu tiên xe có thể chưa có remain -> lấy màu từ BusData
        if(!colors.length) colors = this.levelColors();
        // màu Exact đã phát đủ số ghế -> không chọn nữa
        let notDone = colors.filter(c => this.exactLeft(c) > 0);
        if(notDone.length) colors = notDone;
        if(!colors.length) return undefined;
        // màu weight = 0 bị bỏ khỏi chuỗi (trừ khi mọi màu đều 0)
        let weighted = colors.filter(c => this.weightOf(c) > 0);
        if(weighted.length) colors = weighted;
        colors.sort((a, b) => a - b);
        if(this.loopRowsLeft <= 0 || !colors.includes(this.loopColor)) {
            // màu Weight < 1 tích dần lượt (mỗi lần tới lượt +Weight), đủ 1 lượt mới ra 1 cụm -> ra thưa hơn,
            // cụm vẫn đủ dài; không màu nào đủ lượt sau 1 vòng thì lấy màu tích nhiều nhất
            let c = this.loopColor, pick: number = undefined;
            for(let t = 0; t < colors.length && pick === undefined; t++) {
                c = colors.find(v => v > c) ?? colors[0];
                let f = weighted.length ? Math.min(1, this.weightOf(c)) : 1;
                this.loopCredit[c] = (this.loopCredit[c] ?? 1 - f) + f;
                if(this.loopCredit[c] >= 1 - 1e-6) pick = c;
            }
            if(pick === undefined) pick = colors.reduce((a, b) => (this.loopCredit[b] ?? 0) > (this.loopCredit[a] ?? 0) ? b : a);
            this.loopCredit[pick] = Math.max(0, (this.loopCredit[pick] ?? 1) - 1);
            this.loopColor = pick;
            let [lo, hi] = this.loopRunRange(pick);
            this.loopRowsLeft = lo + Math.floor(Math.random() * (hi - lo + 1));
        }
        this.loopRowsLeft--;
        return this.loopColor;
    }

    // độ dài cụm [min, max] của màu c: Loop Rows Min..Max, nhân thêm Weight nếu Weight > 1 (Weight < 1 không làm cụm ngắn đi)
    loopRunRange(c: number): [number, number] {
        let lo = Math.max(1, Math.round(this.loopRowsMin));
        let hi = Math.max(lo, Math.round(this.loopRowsMax));
        let w = Math.max(1, this.weightOf(c));
        let cLo = Math.max(lo, Math.round(lo * w));
        return [cLo, Math.max(cLo, Math.round(hi * w))];
    }

    weightOf(c: number): number {
        let w = this.colorWeights?.find(x => x.color == c);
        return w ? Math.max(0, w.weight) : 1;
    }

    // ---- Color Weights > Exact: màu chỉ sinh đúng số row = tổng số ghế xe màu đó ----
    exactSpawned: { [c: number]: number } = {};
    exactQuota: { [c: number]: number } = {};

    // map xuống hố: mọi màu chỉ ra đúng số ghế -> cuối màn không thừa người
    isExact(c: number) { return !!this.holeLine || !!this.colorWeights?.find(x => x.color == c)?.exact; }

    // tổng số ghế xe màu c (1 ghế = 1 row); xe chưa dựng thì đếm trong LinearHumanData
    exactQuotaOf(c: number): number {
        if(this.exactQuota[c] !== undefined) return this.exactQuota[c];
        let buses = (this.buses ?? []).filter(b => b?.isValid && !this.isGroupBus(b));
        if(buses.length) {
            return this.exactQuota[c] = buses.filter(b => b.color == c).reduce((s, b) => s + b.seats.length, 0);
        }
        return LinearHumanData.filter(v => v == c).length;
    }

    // số row màu c còn được sinh (Infinity nếu màu không bật Exact)
    exactLeft(c: number): number {
        if(c === undefined || c < 0 || !this.isExact(c)) return Infinity;
        return this.exactQuotaOf(c) - (this.exactSpawned[c] ?? 0);
    }

    // Ô i là đầu 1 cụm màu Exact c: nếu phát hết cụm này mà số row c còn lại < Loop Rows Min thì phần dư đó
    // sau này thành 1 cụm lẻ 1..3 row -> kéo dài luôn cụm này (tô màu c cho các ô trống ngay sau cụm) để
    // lấy hết phần dư. Ô sinh theo thứ tự i, i-1, i-2... (ô số nhỏ hơn sinh sau).
    fitExactRun(i: number, c: number) {
        let n = this.ringSlotColors.length;
        if(!n) return;
        let ahead = (i + 1) % n;
        if((this.ringSlots[ahead]?.color ?? this.ringSlotColors[ahead]) == c) return; // không phải đầu cụm
        let left = this.exactLeft(c);
        if(!(left > 0) || left == Infinity) return;
        // số ô trống của cụm (ô đang có row thì không sinh thêm)
        let L = 0, j = i;
        for(let k = 0; k < n && this.ringSlotColors[j] == c; k++, j = (j - 1 + n) % n) {
            if(j == i || !this.ringSlots[j]) L++;
        }
        let extra = left - L;
        if(extra <= 0 || extra >= this.loopRunRange(c)[0]) return;
        let end = j; // ô đầu tiên sau cụm
        let painted: [number, number][] = [];
        for(let k = 0; k < n && extra > 0 && j != i && !this.ringSlots[j]; k++, j = (j - 1 + n) % n) {
            painted.push([j, this.ringSlotColors[j]]);
            this.ringSlotColors[j] = c;
            extra--;
        }
        if(extra <= 0) return;
        // không kéo dài được (sau cụm hết ô trống, vd chạm cuối vòng) -> trả lại các ô vừa tô, rồi cắt ngắn cụm
        // này để phần còn lại đủ Loop Rows Min (vẫn giữ cụm này >= Min)
        painted.forEach(([t, old]) => this.ringSlotColors[t] = old);
        let next = this.ringSlots[end]?.color ?? this.ringSlotColors[end];
        let min = this.loopRunRange(c)[0];
        let cut = min - (left - L);
        if(L - cut < min || next === undefined || next < 0 || next == c) return;
        // cắt `cut` ô cuối cụm (ô trống, sinh sau cùng) sang màu ô liền sau cụm
        let t = (end + 1) % n;
        for(let k = 0; k < cut; k++, t = (t + 1) % n) {
            if(t == i || this.ringSlots[t]) return;
            this.ringSlotColors[t] = next;
        }
    }

    // ô i định sinh màu Exact đã phát đủ -> lấy màu ô bên cạnh (cụm liền màu), không có thì màu khác còn sinh được
    exactSubstitute(i: number): number {
        let n = this.ringSlotColors.length;
        let ok = (c: number) => c !== undefined && c >= 0 && this.exactLeft(c) > 0
            && (!this.stopOn() || this.needColors().has(c));
        for(const j of [(i + 1) % n, (i - 1 + n) % n]) {
            if(ok(this.ringSlotColors[j])) return this.ringSlotColors[j];
        }
        let list = this.levelColors().filter(ok);
        if(!list.length) list = this.levelColors().filter(c => this.exactLeft(c) > 0);
        return list.length ? list[(Math.random() * list.length) | 0] : undefined;
    }

    // các màu còn xe cần người (xe ở bãi + xe trong slot chưa đủ người)
    needColors(): Set<number> {
        return new Set(this.activeBuses().filter(b => b.remain > 0).map(b => b.color as number));
    }

    stopOn() {
        return this.stopFinishedSpawn && !this.recolorFinished && this.spawnMode == SpawnMode.ColorLoop;
    }

    // màu xe còn cần lúc lần trước kiểm tra màu vừa hết xe (chỉ xử lý khi tập này đổi -> không tốn mỗi frame)
    finishedKey: string = '';
    finishedPrev = new Set<number>();

    // stopFinishedSpawn: màu nào vừa hết xe mà cụm của nó đang ra dở ở đầu vào (cụm vắt qua chỗ cuối đường ->
    // đầu vào) thì các row chưa ra của cụm đó được phép hiện lại nốt 1 lần (ra hết lượt). Các row khác của màu
    // đó chạy tới cuối đường sẽ bị bỏ (xem updateRing), ô trống được lấp màu còn cần.
    markFinishedTurns() {
        if(!this.stopOn() || !this.ringSlots.length) return;
        let need = this.needColors();
        let key = Array.from(need).sort((a, b) => a - b).join(',');
        if(key == this.finishedKey) return;
        let prev = this.finishedPrev;
        this.finishedKey = key;
        this.finishedPrev = need;
        if(!need.size || !prev.size) return;
        let dead = Array.from(prev).filter(c => !need.has(c));
        if(!dead.length) return;
        let n = this.ringSlots.length;
        // ô vừa qua đầu vào (quãng đường nhỏ nhất) và ô sắp tới cuối đường (ngay trước nó)
        let j0 = 0, dmin = Infinity;
        for(let i = 0; i < n; i++) { let d = this.ringSlotDis(i); if(d < dmin) { dmin = d; j0 = i; } }
        let jEnd = (j0 - 1 + n) % n;
        let cols = this.ringSlotColors;
        dead.forEach(c => {
            // cụm màu c đang ra dở = có cả ô vừa ra (j0) lẫn ô sắp tới lượt (jEnd)
            if(cols[j0] != c || cols[jEnd] != c) return;
            for(let k = 0, j = jEnd; k < n && cols[j] == c; k++, j = (j - 1 + n) % n) {
                let row = this.ringSlots[j];
                if(row && row.color == c) row.finishTurn = true;
            }
        });
    }

    // stopFinishedSpawn: ô i thuộc cụm màu `old` đã hết xe -> tô lại cả cụm (theo màu ô) thành các cụm mới
    // loopRowsMin..Max row theo vòng màu (chỉ các màu còn cần). Ưu tiên độ dài cụm (kể cả khi còn ít màu, không để
    // cụm phình to vì gộp liên tục), sau đó mới tới đúng thứ tự vòng màu. Cụm quá ngắn thì gộp vào cụm bên cạnh
    // nếu không vượt max. Row màu cũ còn đang chạy giữ màu tới cuối đường thì bị bỏ, ô được lấp đúng màu mới của ô.
    mergeDeadRun(i: number, old: number, need: Set<number>): number {
        if(!need.size) return undefined;
        let n = this.ringSlots.length, cols = this.ringSlotColors;
        let s = i, e = i;
        for(let k = 0; k < n && cols[(s - 1 + n) % n] == old; k++) s = (s - 1 + n) % n;
        for(let k = 0; k < n && cols[(e + 1) % n] == old; k++) e = (e + 1) % n;
        let len = Math.min(n, ((e - s + n) % n) + 1);
        // ô số nhỏ hơn = gần đầu vào hơn = sinh sau
        let after = cols[(s - 1 + n) % n], before = cols[(e + 1) % n];
        let okA = len < n && after >= 0 && need.has(after);
        let okB = len < n && before >= 0 && need.has(before);
        let lo = Math.max(1, Math.round(this.loopRowsMin));
        let hi = Math.max(lo, Math.round(this.loopRowsMax));
        let list = Array.from(need).sort((a, b) => a - b);
        let m = list.length;
        let next = (c: number) => list.find(v => v > c) ?? list[0];
        let fill = (j: number, c: number) => { cols[j] = c; };
        if(m == 1) {
            for(let t = 0; t < len; t++) fill((s + t) % n, list[0]);
            return cols[i];
        }
        // độ dài cụm liền kề (theo màu ô) để biết gộp vào có vượt loopRowsMax không
        let runLen = (start: number, step: number, c: number) => {
            let l = 0;
            for(let j = start; l < n && cols[j] == c; j = (j + step + n) % n) l++;
            return l;
        };
        let la = okA ? runLen((s - 1 + n) % n, -1, after) : 0;
        let lb = okB ? runLen((e + 1) % n, 1, before) : 0;
        // màu các cụm mới đi theo vòng màu: c1 = màu thứ o sau cụm sinh trước (o = 1 là nối liền), c2 = next(c1)...
        let ref = before >= 0 ? before : old;
        let cyc = (o: number) => { let c = ref; for(let t = 0; t < o; t++) c = next(c); return c; };
        // chọn số cụm K và màu bắt đầu: ưu tiên độ dài cụm trong loopRowsMin..Max (kể cả cụm bên cạnh bị dính
        // cùng màu), sau đó mới tới đúng thứ tự vòng màu
        // gộp vào 2 cụm bên cạnh: số row cho cụm sinh sau (phía ô s) sao cho 2 cụm ít vượt loopRowsMax nhất,
        // ngang nhau thì chia gần đôi
        let splitHead = () => {
            if(!okA) return 0;
            if(!okB) return len;
            let bh = Math.ceil(len / 2), bc = Infinity;
            for(let h = 0; h <= len; h++) {
                let c = Math.max(0, la + h - hi) + Math.max(0, lb + len - h - hi) + Math.abs(h - len / 2) * 0.001;
                if(c < bc) { bc = c; bh = h; }
            }
            return bh;
        };
        // row thiếu so với loopRowsMin phạt nặng (WS), row vượt loopRowsMax phạt nhẹ hơn (WL); cả 2 đều nặng hơn 1 chỗ
        // nhảy màu (BREAK) -> độ dài cụm luôn được ưu tiên hơn thứ tự màu, và thà dài hơn max chút còn hơn ngắn hơn min
        const BREAK = 2, WS = 12, WL = 3;
        let mid = (lo + hi) / 2;
        let best = -1, bestO = 1, bestCost = Infinity;
        for(let K = 0; K <= len; K++) {
            if(K == 0) {
                if(!okA && !okB) continue;
                let ha = splitHead();
                // 2 bên cùng màu thì gộp vào sẽ dính thành 1 cụm dài la + len + lb
                let cost = okA && okB && after == before
                    ? WL * Math.max(0, la + len + lb - hi)
                    : WL * (Math.max(0, la + ha - hi) + Math.max(0, lb + (len - ha) - hi));
                if(okA && okB && next(before) != after) cost += BREAK;
                if(cost < bestCost) { bestCost = cost; best = 0; }
                continue;
            }
            let base = Math.floor(len / K), rem = len - base * K;
            let first = base + (rem > 0 ? 1 : 0), last = base + (K <= rem ? 1 : 0);
            let lenCost = 0;
            for(let k = 0; k < K; k++) { let l = base + (k < rem ? 1 : 0); lenCost += WS * Math.max(0, lo - l) + WL * Math.max(0, l - hi); }
            for(let o = 1; o <= m; o++) {
                let c1 = cyc(o), cK = cyc(o + K - 1);
                let cost = lenCost;
                if(okB && c1 == before) cost += WL * Math.max(0, lb + first - hi) + BREAK;
                if(okA && cK == after) cost += WL * Math.max(0, la + last - hi) + BREAK;
                if(o != 1) cost += BREAK;
                if(okA && next(cK) != after) cost += BREAK;
                cost += Math.abs(len / K - mid) * 0.001;
                if(cost < bestCost) { bestCost = cost; best = K; bestO = o; }
            }
        }
        if(best <= 0) {
            // gộp vào cụm bên cạnh: phần gần đầu vào theo cụm sinh sau, phần còn lại theo cụm sinh trước
            let ha = splitHead();
            for(let t = 0; t < len; t++) fill((s + t) % n, t < ha ? after : before);
            return cols[i];
        }
        let seq: number[] = [];
        for(let k = 0; k < best; k++) seq.push(cyc(bestO + k));
        let K = best;
        let base = Math.floor(len / K);
        let lens = Array(K).fill(base);
        for(let k = 0; k < len - base * K; k++) lens[k]++;
        let lb2 = Math.min(lo, base), hb2 = Math.max(hi, base + 1);
        for(let t = 0; t < K * 4; t++) {
            let x = (Math.random() * K) | 0, y = (Math.random() * K) | 0;
            if(x != y && lens[x] > lb2 && lens[y] < hb2) { lens[x]--; lens[y]++; }
        }
        // cụm đầu tiên nằm sát cụm sinh trước (phía ô e), đi dần về phía ô s
        let pos = 0;
        lens.forEach((l, k) => { for(let j = 0; j < l; j++, pos++) fill((e - pos + n) % n, seq[k]); });
        return cols[i];
    }

    // màu của row lấp chỗ trống theo fillMode (người dư, không tính vào sức chứa xe)
    fillColor(): number {
        if(this.fillMode == FillMode.None) return undefined;
        let list = this.fillMode == FillMode.WinColors
            ? Array.from(new Set(this.activeBuses().filter(b => b.remain > 0).map(b => b.color as number)))
            : this.levelColors();
        if(!list.length) return undefined;
        return list[(Math.random() * list.length) | 0];
    }

    // màu xe còn chờ người lúc lần trước đổi màu cụm chết (đổi khác thì mới quét lại)
    ringNeedKey: string = '';

    // ColorLoop + recolorFinished: màu nào không còn xe cần thì đổi NGAY cả cụm ô liền nhau mang màu đó (kể cả
    // các row đang chạy trên đó) sang màu kế tiếp còn cần, để gần cuối màn không thành mỗi row 1 màu
    recolorDeadClusters() {
        if(this.spawnMode != SpawnMode.ColorLoop || !this.ringSlots.length) return;
        let need = new Set(this.activeBuses().filter(b => b.remain > 0).map(b => b.color as number));
        let key = Array.from(need).sort((a, b) => a - b).join(',');
        if(key == this.ringNeedKey) return;
        this.ringNeedKey = key;
        if(!need.size) return;
        let n = this.ringSlots.length;
        let colors = this.ringSlotColors;
        // bắt đầu quét ở chỗ đổi màu để không cắt đôi 1 cụm nằm vắt qua ô 0
        let start = 0;
        while(start < n && colors[start] == colors[(start - 1 + n) % n]) start++;
        if(start >= n) start = 0;
        for(let k = 0; k < n; ) {
            let i = (start + k) % n;
            let old = colors[i];
            let len = 1;
            while(len < n - k && colors[(i + len) % n] == old) len++;
            if(old < 0 || !need.has(old)) {
                this.loopRowsLeft = 0;
                let c = this.nextLoopColor();
                this.loopRowsLeft = 0;
                if(c === undefined) return;
                for(let j = 0; j < len; j++) colors[(i + j) % n] = c;
            }
            k += len;
        }
        // row đang chạy mang màu chết -> tô lại theo màu mới của ô
        this.ringSlots.forEach((row, i) => {
            if(!row || need.has(row.color) || colors[i] < 0) return;
            this.recolorRow(row, colors[i]);
        });
    }

    // Số ô trên ring thường không chia hết cho số row mỗi cụm nên chỗ nối vòng còn 1 cụm ngắn lẻ màu.
    // Ưu tiên gộp cụm lẻ nếu tổng không vượt loopRowsMax; nếu vượt thì mượn row từ cụm kế bên.
    // Trước đây luôn gộp cả cụm nên một cụm 6..10 row có thể bị cộng thêm phần lẻ và dài hơn max.
    fixShortRuns(slot: number) {
        if(this.spawnMode != SpawnMode.ColorLoop) return;
        let cols = this.ringSlotColors, n = cols.length;
        if(!n || cols.some(c => c < 0)) return;
        let min = Math.max(1, Math.round(this.loopRowsMin));
        let max = Math.max(min, Math.round(this.loopRowsMax));
        let start = 0;
        while(start < n && cols[start] == cols[(start - 1 + n) % n]) start++;
        if(start >= n) return;
        let runs: number[][] = [];
        for(let k = 0; k < n; ) {
            let i = (start + k) % n, len = 1;
            while(len < n - k && cols[(i + len) % n] == cols[i]) len++;
            runs.push([i, len]);
            k += len;
        }
        if(runs.length < 2) return;
        for(let r = 0; r < runs.length; r++) {
            let [i, len] = runs[r];
            // mọi cụm (kể cả màu Weight < 1) phải đủ Loop Rows Min
            if(len >= min) continue;
            if(((slot - i) % n + n) % n >= len) continue;
            let old = cols[i];
            // Chọn cụm nằm cạnh thật trên đường: ô 0 và ô n-1 chỉ liền nhau qua chỗ dịch chuyển cuối -> đầu đường.
            let touches0 = ((0 - i) % n + n) % n < len;
            let nb = touches0 ? runs[(r + 1) % runs.length] : runs[(r - 1 + runs.length) % runs.length];
            let [nbStart, nbLen] = nb;
            let paint = (s: number, c: number) => {
                cols[s] = c;
                let row = this.ringSlots[s];
                if(row && row.color != c) this.recolorRow(row, c);
            };
            if(len + nbLen <= max) {
                // Gộp vẫn nằm trong giới hạn max.
                let c = cols[nbStart];
                for(let j = 0; j < len; j++) paint((i + j) % n, c);
            } else {
                // Giữ thành hai cụm và chuyển vừa đủ row ở biên. Không làm cụm bên cạnh ngắn hơn min.
                let take = Math.min(min - len, Math.max(0, nbLen - min));
                for(let j = 0; j < take; j++) {
                    let s = touches0 ? (nbStart + j) % n : (nbStart + nbLen - take + j) % n;
                    paint(s, old);
                }
            }
            return;
        }
    }

    recolorRow(row: RingRow, c: number) {
        row.humans.forEach(h => this.setHumanColor(h, c));
        row.color = c;
    }

    // bỏ hẳn 1 row trên ring (trả người về pool)
    removeRingRow(i: number) {
        let row = this.ringSlots[i];
        if(!row) return;
        row.humans.forEach(h => {
            if(!h?.isValid) return;
            this.dropHuman(h);
            this.humanBaseScale.delete(h);
            h.row = null;
            pm.despawn(h);
        });
        row.slotIndex = -1;
        this.ringSlots[i] = null;
    }

    // màu cho ô i đang trống đi qua đầu vào: giữ màu cũ của ô nếu còn xe cần màu đó (hoặc recolorFinished tắt);
    // không thì lấy màu kế tiếp và đổi luôn cả cụm ô liền nhau đang mang màu cũ -> cụm vẫn liền 1 màu
    ringRefillColor(i: number): number {
        if(this.spawnMode != SpawnMode.ColorLoop) return this.nextRowColor();
        let need = new Set(this.activeBuses().filter(b => b.remain > 0).map(b => b.color as number));
        let old = this.ringSlotColors[i];
        if(old >= 0 && (need.has(old) || !(this.recolorFinished || this.stopOn()))) return old;
        if(old >= 0 && this.stopOn()) return this.mergeDeadRun(i, old, need);
        let c = this.nextLoopColor();
        if(c === undefined) return undefined;
        this.ringSlotColors[i] = c;
        if(old >= 0) {
            let n = this.ringSlots.length;
            for(const step of [1, -1]) {
                for(let k = 1, j = (i + step + n) % n; k < n && this.ringSlotColors[j] == old; k++, j = (j + step + n) % n) {
                    this.ringSlotColors[j] = c;
                }
            }
            // cụm cũ đã đổi sang màu này -> lần sau lấy màu khác
            this.loopRowsLeft = 0;
        }
        // ô cuối cùng vừa có màu (prefill < 1) -> sửa cụm lẻ ở chỗ nối vòng
        if(old < 0 && !this.ringSlotColors.some(v => v < 0)) this.fixShortRuns(i);
        return this.ringSlotColors[i];
    }

    // ---- SnakeLoop: đám đông trên vòng khép kín + hàng chờ trên đường rắn ----
    // Người luôn đi theo row (humanPerRow làn đứng ngang thẳng hàng), mỗi người trong row 1 màu riêng, trộn đều
    // (bốc ngẫu nhiên từ túi trộn màu crowdMix, tránh trùng màu người bên cạnh / người phía trước).
    // Vòng chia ô cố định (ringSlots: mỗi ô = 1 row cố định) quay vòng mãi, không có điểm cuối. Người đi qua lối ra k mà
    // cùng màu xe ở slot k thì rời vòng lên xe, chỗ của người đó trống. Đường rắn: hàng chờ gồm các row đi liền nhau;
    // ô có chỗ trống đi tới mốc nhập vòng thì người của row đầu hàng chờ cua vào lấp chỗ trống (cùng làn, không có thì
    // làn gần nhất), row đầu hết người thì cả hàng chờ dồn lên 1 row, row mới sinh ở đầu đường rắn.
    // Vòng kín người thì hàng chờ đứng yên (Idle, không vung tay).

    // hàng chờ: các row ([0] = row đầu; humans[j] = người ở làn j, null = trống; q = quãng đường từ đầu đường rắn)
    snakeRows: { humans: Human[], q: number }[] = [];
    // u lần trước của từng ô trên vòng (biết ô vừa đi qua mốc nào)
    snakeLastU: number[] = [];
    // túi trộn màu: mỗi lượt bỏ vào humanPerRow người cùng màu (1 row theo chuỗi màu), bốc ngẫu nhiên từng người
    crowdBag: number[] = [];
    // xô lệch riêng của từng người (crowdJitter > 0): a = trước/sau, l = trái/phải, y = quay người (độ)
    crowdJit = new Map<Human, { a: number, l: number, y: number }>();
    // người vừa cua vào vòng, chưa đi hết 1 vòng -> chưa xét lên xe
    crowdEntering = new Set<Human>();
    // độ lệch còn lại lúc vừa nhảy vào ô trên vòng (d = trước/sau, l = trái/phải), giảm dần cho khỏi giật
    crowdLag = new Map<Human, { d: number, l: number }>();
    // chỗ đã đặt lần trước của từng người (placeCrowdHuman): không đổi thì bỏ qua, khỏi set lại transform mỗi frame
    crowdPlaced = new Map<Human, { d: number, off: number, a: number, s: number, pos: Vec3 }>();
    private crowdPose = { pos: new Vec3(), tangent: new Vec3(), side: new Vec3() };
    private crowdP = new Vec3();
    // thời gian đứng yên liên tục của người trên hàng chờ (đổi sang Idle trễ 1 chút cho khỏi nháy animation)
    crowdStill = new Map<Human, number>();

    initSnakeRing() {
        const road = this.line3DRing;
        const L = road.loopLength;
        if(L <= 0) return;
        const n = Math.max(1, Math.round(L / Math.max(0.05, this.ringRowSpacing)));
        this.ringLoop = L;
        this.ringProgress = 0;
        this.ringSlots = [];
        for(let i = 0; i < n; i++) {
            let cell = new RingRow();
            cell.slotIndex = i;
            this.ringSlots.push(cell);
        }
        this.ringSlotColors = Array(n).fill(-1);
        this.snakeLastU = Array(n).fill(-1);
        this.snakeRows = [];
        this.crowdBag = [];
        this.crowdJit.clear();
        this.crowdEntering.clear();
        this.crowdLag.clear();
        this.crowdPlaced.clear();
        this.crowdStill.clear();
        this.exactSpawned = {};
        this.exactQuota = {};
        this.ringExit = null;
        this.ringExits = road.getExits();
        this.finishedKey = '';
        this.resetSpawnSequence();
        // người có sẵn trên vòng: đổ từ ô cuối vòng (gần chỗ nhập vòng nhất) về
        let fill = Math.round(n * Math.max(0, Math.min(1, this.ringPrefill)));
        let prev: Human[] = [];
        for(let i = n - 1; i >= 0 && fill > 0; i--, fill--) {
            let row = this.makeCrowdRow(prev);
            row.forEach((h, j) => h && this.putInCell(this.ringSlots[i], h, j));
            if(!row.some(h => h)) break;
            prev = row;
        }
        this.fillSnakeRows();
        this.updateSnakeRing(0);
    }

    // màu của 1 row mới theo chuỗi màu như ring thường (exact đếm theo row = 1 ghế); hết màu thì undefined
    nextCrowdRowColor(): number {
        let color = this.nextRowColor();
        if(color === undefined) return undefined;
        if(this.spawnMode == SpawnMode.ColorLoop && this.exactLeft(color) <= 0) {
            let ok = this.levelColors().filter(c => this.exactLeft(c) > 0 && this.weightOf(c) > 0);
            if(!ok.length) return undefined;
            color = ok[Math.floor(Math.random() * ok.length)];
        }
        if(this.isExact(color)) this.exactSpawned[color] = (this.exactSpawned[color] ?? 0) + 1;
        return color;
    }

    // màu của 1 người mới: bốc ngẫu nhiên trong túi trộn màu, cố tránh các màu trong avoid (người bên cạnh / phía trước)
    // crowdMix = 0 -> lấy theo thứ tự (cùng màu đi liền nhau)
    nextCrowdColor(avoid: number[] = []): number {
        const mix = Math.max(this.humanPerRow, Math.round(this.crowdMix));
        while(this.crowdBag.length < mix) {
            let c = this.nextCrowdRowColor();
            if(c === undefined) break;
            for(let k = 0; k < this.humanPerRow; k++) this.crowdBag.push(c);
        }
        const bag = this.crowdBag;
        if(!bag.length) return undefined;
        let i = 0;
        if(this.crowdMix > 0) {
            i = Math.floor(Math.random() * bag.length);
            for(let t = 0; t < 12 && avoid.includes(bag[i]); t++) i = Math.floor(Math.random() * bag.length);
        }
        return bag.splice(i, 1)[0];
    }

    // 1 người mới của đám đông (chưa đặt vào đâu)
    spawnCrowdHuman(avoid: number[] = []): Human {
        let c = this.nextCrowdColor(avoid);
        if(c === undefined) return null;
        let h = this.spawnRingHuman(c);
        if(!h) return null;
        h.row = null;
        const J = this.crowdJitter;
        if(J > 0) {
            const sp = this.ringLoop / Math.max(1, this.ringSlots.length), r = () => Math.random() * 2 - 1;
            this.crowdJit.set(h, { a: r() * 0.25 * sp * J, l: r() * 0.2 * this.ringLaneGap * J, y: r() * 25 * J });
        }
        return h;
    }

    // 1 row mới đủ humanPerRow người, màu trộn: tránh trùng màu người bên trái và người cùng làn ở row phía trước (prev)
    makeCrowdRow(prev: Human[] = []): Human[] {
        let row: Human[] = [];
        for(let j = 0; j < this.humanPerRow; j++) {
            let avoid = [row[j - 1]?.color, prev[j]?.color].filter(c => c !== undefined) as number[];
            row.push(this.spawnCrowdHuman(avoid));
        }
        return row;
    }

    putInCell(cell: RingRow, h: Human, lane: number) {
        h.row = cell;
        cell.humans.push(h);
        cell.lanes.push(lane);
        cell.color = h.color;
    }

    // sinh thêm row ở đầu đường rắn tới khi kín hàng chờ (row mới cách row cuối đúng 1 ô)
    fillSnakeRows() {
        const road = this.line3DRing;
        if(road.loopStart <= 0) return;
        const sp = this.ringLoop / this.ringSlots.length;
        for(let k = 0; k < 500; k++) {
            let tail = this.snakeRows[this.snakeRows.length - 1];
            let q = tail ? tail.q - sp : road.snakeHold;
            // chỉ sinh khi đầu đường rắn còn đủ 1 khoảng -> row mới không đè lên row cuối
            if(q < -1e-4) break;
            let humans = this.makeCrowdRow(tail?.humans);
            if(!humans.some(h => h)) break;
            let row = { humans, q: Math.max(0, q) };
            this.snakeRows.push(row);
            // đặt ngay: người mới lấy từ pool đang ở gốc node (giữa vòng), để tới frame sau mới đặt thì hiện 1 frame ở giữa vòng
            humans.forEach((h, j) => h && this.placeCrowdHuman(h, row.q, j, 0, (row.q + 0.05) / 0.3));
        }
    }

    // đặt 1 người tại quãng đường d (đường rắn -> vòng, quá cuối thì quay vòng) ở làn lane
    placeCrowdHuman(h: Human, d: number, lane: number, dt: number, grow = 1) {
        if(!h?.isValid) return;
        const road = this.line3DRing, k = this.ringScale;
        const jit = this.crowdJit.get(h);
        let lag = this.crowdLag.get(h), ld = 0, ll = 0;
        if(lag) {
            const f = Math.exp(-Math.max(0, dt) * 8);
            lag.d *= f;
            lag.l *= f;
            if(Math.abs(lag.d) < 1e-3 && Math.abs(lag.l) < 1e-3) this.crowdLag.delete(h);
            ld = lag.d;
            ll = lag.l;
        }
        let dd = road.wrapDistance(Math.max(0, d + ld + (jit?.a ?? 0)));
        let off = (lane - (this.humanPerRow - 1) / 2) * this.ringLaneGap + ll + (jit?.l ?? 0);
        let s = (this.humanBaseScale.get(h) ?? h.node.scale.x) * Math.max(0, Math.min(1, grow));
        // người đứng yên (hàng chờ chưa dồn lên) -> giữ nguyên, khỏi tính lại + set transform (mỗi lần set
        // là đánh dấu lại cả ~30 node con của người). dt <= 0 (xếp lại / editor đổi đường) thì luôn đặt lại.
        const last = this.crowdPlaced.get(h);
        if(dt > 0 && last && last.d === dd && last.off === off && last.s === s && last.pos.equals(h.node.position)) return;
        const pose = road.getLocalPose(dd, this.crowdPose);
        const angle = toDegree(Math.atan2(pose.tangent.y, pose.tangent.x)) - 90 + (jit?.y ?? 0);
        const p = Vec3.scaleAndAdd(this.crowdP, pose.pos, pose.side, off);
        // map nghiêng: thân người nhô lên trên màn hình -> dời chân xuống 1 chút cho khối người nằm giữa đường
        p.y -= this.crowdShift;
        p.multiplyScalar(1 / k);
        h.node.setPosition(p);
        if(!last || last.a !== angle || dt <= 0) h.node.setRotationFromEuler(0, 0, angle);
        if(!last || last.s !== s || dt <= 0) h.node.setScale(s, s, s);
        if(last) { last.d = dd; last.off = off; last.a = angle; last.s = s; last.pos.set(p); }
        else this.crowdPlaced.set(h, { d: dd, off, a: angle, s, pos: p.clone() });
        if(dt <= 0) h.spin();
    }

    // người trên hàng chờ: chạy -> Run ngay, đứng yên > 0.15s -> Idle
    setCrowdMoving(h: Human, moved: boolean, dt: number) {
        if(EDITOR_NOT_IN_PREVIEW || !h?.isValid) return;
        if(moved) {
            this.crowdStill.set(h, 0);
            if(!h.moving) h.setMoving(true);
            return;
        }
        let t = (this.crowdStill.get(h) ?? 0) + dt;
        this.crowdStill.set(h, t);
        if(h.moving && t > 0.15) h.setMoving(false);
    }

    updateSnakeRing(dt: number) {
        const road = this.line3DRing;
        const L = this.ringLoop, n = this.ringSlots.length;
        if(L <= 0 || !n) return;
        const sp = L / n, v = this.ringSpeed, lanes = this.humanPerRow;
        const start = road.loopStart, hold = road.snakeHold;
        // chỗ trống tới mốc này đúng lúc row đầu hàng chờ (đứng ở hold) chạy tới chỗ bắt đầu vòng
        const mark = L - (start - hold);
        const live = dt > 0 && !this.lose;
        this.ringProgress = (this.ringProgress + dt * v) % L;
        this.ringSlots.forEach((cell, i) => {
            let u = ((i * sp + this.ringProgress) % L + L) % L;
            let last = this.snakeLastU[i];
            this.snakeLastU[i] = u;
            let wrapped = last >= 0 && u < last;
            if(wrapped) cell.humans.forEach(h => this.crowdEntering.delete(h));
            if(live && last >= 0 && cell.humans.length < lanes) {
                let crossed = wrapped ? (mark > last || mark <= u) : (last < mark && mark <= u);
                let head = this.snakeRows[0];
                if(start > 0 && crossed && head && head.q >= hold - sp * 0.5) {
                    for(let j = 0; j < lanes; j++) {
                        if(cell.lanes.includes(j)) continue;
                        // row đầu hết người: bỏ row đó, lấy tiếp ở row kế (đang dồn lên ngay sau) -> ô luôn được lấp đủ,
                        // không thì ô đi qua mốc với chỗ trống và phải chờ hết 1 vòng mới được lấp
                        while(head && !head.humans.some(h => h)) {
                            this.snakeRows.shift();
                            head = this.snakeRows[0];
                            if(head && head.q < hold - sp * 1.5) head = null;
                        }
                        if(!head) break;
                        // người cùng làn ở row đầu, không có thì người ở làn gần nhất
                        let src = -1;
                        for(let o = 0; o < lanes && src < 0; o++) {
                            if(head.humans[j - o]) src = j - o;
                            else if(head.humans[j + o]) src = j + o;
                        }
                        let h = head.humans[src];
                        head.humans[src] = null;
                        this.putInCell(cell, h, j);
                        this.crowdEntering.add(h);
                        // nhảy từ chỗ đang đứng sang đúng chỗ trong ô -> giữ độ lệch rồi giảm dần
                        let old = this.crowdLag.get(h);
                        this.crowdLag.set(h, { d: (old?.d ?? 0) + head.q - (start + u - L), l: (old?.l ?? 0) + (src - j) * this.ringLaneGap });
                        this.crowdStill.delete(h);
                        if(!EDITOR_NOT_IN_PREVIEW && !h.moving) h.setMoving(true);
                    }
                    if(head && !head.humans.some(h => h) && head === this.snakeRows[0]) this.snakeRows.shift();
                } else if(start <= 0 && wrapped) {
                    // không có đường rắn: ô qua điểm đầu vòng thì sinh người mới lấp chỗ trống luôn
                    for(let j = 0; j < lanes; j++) {
                        if(cell.lanes.includes(j)) continue;
                        let h = this.spawnCrowdHuman();
                        if(h) this.putInCell(cell, h, j);
                    }
                }
            }
            cell.humans.forEach((h, j) => {
                let d = this.crowdEntering.has(h) ? start + u - L : start + u;
                this.placeCrowdHuman(h, d, cell.lanes[j], dt);
            });
        });
        // hàng chờ dồn lên theo row (row đầu tới hold, mỗi row cách row trước 1 ô)
        this.snakeRows.forEach((row, idx) => {
            let lim = idx == 0 ? hold : this.snakeRows[idx - 1].q - sp;
            let moved = live && row.q < lim - 1e-4;
            if(moved) row.q = Math.min(lim, row.q + v * dt);
            row.humans.forEach((h, j) => {
                if(!h) return;
                this.setCrowdMoving(h, moved, dt);
                // row mới sinh ở đầu đường rắn hiện dần
                this.placeCrowdHuman(h, row.q, j, dt, (row.q + 0.05) / 0.3);
            });
        });
        if(live) this.fillSnakeRows();
    }

    // quãng đường (local Line3DRing) của người thứ j trong ô i trên vòng, không tính xô lệch
    crowdDis(i: number, j: number) {
        const road = this.line3DRing;
        return road.wrapDistance(road.loopStart + Math.max(0, this.snakeLastU[i]));
    }

    // người đi qua lối ra k mà cùng màu xe ở slot k (còn chỗ) -> rời vòng đi lên xe đó
    checkCrowdExit() {
        if(!this.ringExits.length) return;
        const ok = (bus: Bus) => bus && bus.isValid && !bus.moving && bus.remain > 0 && !this.isGroupBus(bus);
        if(!this.slots.some(s => ok(s.bus))) return;
        this.ringSlots.forEach((cell, i) => {
            for(let j = cell.humans.length - 1; j >= 0; j--) {
                let h = cell.humans[j];
                if(this.crowdEntering.has(h)) continue;
                let d = this.crowdDis(i, j);
                let k = this.ringExits.findIndex(e => d >= e.range[0] && d <= e.range[1]);
                let bus = k >= 0 ? this.slots[k]?.bus : null;
                if(!ok(bus) || bus.color != h.color) continue;
                bus.remain--;
                this.boardFromRing(h, bus, this.ringExits[k].end);
            }
        });
    }

    // 1 người rời ring đi lên xe (exitPos = điểm cuối lối ra, null = đi thẳng)
    boardFromRing(h: Human, bus: Bus, exitPos: Vec3 = null) {
        let s = this.humanBaseScale.get(h);
        this.humanBaseScale.delete(h);
        this.crowdJit.delete(h);
        this.crowdEntering.delete(h);
        this.crowdLag.delete(h);
        this.crowdStill.delete(h);
        this.crowdPlaced.delete(h);
        this.removeHuman(h);
        h.bus = bus;
        h.pTween?.stop();
        h.rTween?.stop();
        Ulis.addToParent(h.node, this.getMovingHumanRoot());
        if(s !== undefined) h.node.setScale(s, s, s);
        bus.packing = true;
        bus.pHumans = bus.pHumans.concat([h]);
        this.moveHuman(h, bus, true, exitPos);
    }

    // đổi quãng đường tính theo chiều chạy (0 = đầu vào) sang quãng đường trên Line3DRing (0 = point 0)
    ringPathDis(d: number) {
        return this.ringReverse ? this.line3DRing.totalLength - d : d;
    }

    // quãng đường đã chạy (local Line3DRing, 0 = đầu vào) của ô i lúc này
    ringSlotDis(i: number) {
        let sp = this.ringLoop / this.ringSlots.length;
        let d = ((i * sp + this.ringProgress) % this.ringLoop + this.ringLoop) % this.ringLoop;
        return d * this.line3DRing.totalLength / this.ringLoop;
    }

    updateRing(dt: number) {
        if(this.holeLine) { this.holeLine.update(dt); return; }
        if(!this.ringSlots.length || !this.ringContainer?.isValid) return;
        if(this.snakeMode()) {
            this.updateSnakeRing(dt);
            if(dt > 0 && !this.lose) this.checkCrowdExit();
            return;
        }
        const road = this.line3DRing;
        const total = road.totalLength;
        const n = this.humanPerRow;
        const sp = total / this.ringSlots.length;
        this.ringProgress = (this.ringProgress + dt * this.ringSpeed) % this.ringLoop;
        const k = this.ringScale;
        if(dt > 0 && !this.lose && this.recolorFinished) this.recolorDeadClusters();
        if(dt > 0 && !this.lose && this.stopOn()) this.markFinishedTurns();
        this.ringSlots.forEach((row, i) => {
            let d = this.ringSlotDis(i);
            if(!row) {
                // ô trống vừa đi qua đầu vào -> sinh row mới theo màu của ô (người vô hạn), hiện dần như row vừa quay vòng
                if(dt > 0 && d < sp && !this.lose) {
                    let c = this.ringRefillColor(i);
                    let fresh = c === undefined ? null : this.spawnRingRow(i, c);
                    if(fresh) {
                        fresh.wrapped = true;
                        fresh.humans.forEach(h => h.node.setScale(0, 0, 0));
                        this.ringSlotColors[i] = fresh.color;
                    }
                }
                return;
            }
            if(row.lastDis >= 0 && d < row.lastDis - total * 0.5) {
                row.wrapped = true;
                // stopFinishedSpawn: màu đã hết xe -> chỉ row đang ra nốt lượt được hiện lại (1 lần), còn lại bỏ
                if(dt > 0 && this.stopOn() && !this.activeBuses().some(b => b.remain > 0 && b.color == row.color)) {
                    if(!row.finishTurn) {
                        this.removeRingRow(i);
                        return;
                    }
                    row.finishTurn = false;
                }
                if(dt > 0 && row.humans.length < n) this.topUpRingRow(row);
                // màu không còn xe nào cần -> bỏ row ở cuối đường thay vì quay vòng chiếm chỗ mãi (ô trống sẽ được lấp màu mới)
                if(dt > 0 && this.recolorFinished && this.spawnMode == SpawnMode.ColorLoop
                && !this.activeBuses().some(b => b.remain > 0 && b.color == row.color)) {
                    this.removeRingRow(i);
                    return;
                }
            }
            if(row.wrapped && d > this.ringFade) row.wrapped = false;
            row.lastDis = d;
            let pose = road.getLocalPose(this.ringPathDis(d));
            let ahead = road.getLocalPose(this.ringPathDis(Math.min(total, d + 0.05)));
            let dir = ahead.pos.subtract(pose.pos);
            if(dir.lengthSqr() < 1e-8) dir = pose.tangent.clone().multiplyScalar(this.ringReverse ? -1 : 1);
            let angle = toDegree(Math.atan2(dir.y, dir.x)) - 90;
            // thu nhỏ ở cuối đường, hiện dần ở đầu vào sau khi quay vòng
            let fade = Math.min(1, (total - d) / Math.max(1e-3, this.ringFade));
            if(row.wrapped) fade = Math.min(fade, d / Math.max(1e-3, this.ringFade));
            fade = Math.max(0, fade);
            row.humans.forEach((h, j) => {
                if(!h.isValid) return;
                let off = (row.lanes[j] - (n - 1) / 2) * this.ringLaneGap;
                let target = pose.pos.clone().add(pose.side.clone().multiplyScalar(off)).multiplyScalar(1 / k);
                h.node.setPosition(target);
                h.node.eulerAngles = v3(0, 0, angle);
                let s = (this.humanBaseScale.get(h) ?? h.node.scale.x) * fade;
                h.node.setScale(s, s, s);
                if(dt <= 0) h.spin();
            });
        });
        if(dt > 0 && !this.lose) this.checkRingExit();
    }

    // row đang đi qua lối ra: cùng màu với xe trong slot còn chỗ -> rời row đi lên xe
    checkRingExit() {
        if(!this.ringExit) return;
        const ok = (bus: Bus) => bus && bus.isValid && !bus.moving && bus.remain > 0 && !this.isGroupBus(bus);
        let buses = this.slots.map(s => s.bus).filter(ok);
        if(!buses.length) return;
        const [a, b] = this.ringExit;
        this.ringSlots.forEach((row, i) => {
            if(!row || !row.humans.length) return;
            let d = this.ringPathDis(this.ringSlotDis(i));
            if(d < a || d > b) return;
            let bus = buses.find(bus => bus.color == row.color && bus.remain > 0);
            if(!bus) return;
            let take = row.humans.slice(0, Math.min(bus.remain, row.humans.length));
            bus.remain -= take.length;
            take.forEach(h => this.boardFromRing(h, bus));
            if(!row.humans.length) {
                row.slotIndex = -1;
                this.ringSlots[i] = null;
            }
        });
    }

    // còn row nào trên ring cùng màu với xe đang chờ trong slot không (chưa được tính thua)
    ringCanBoard() {
        let need = new Set(this.slots.map(s => s.bus).filter(b => b && b.isValid && b.remain > 0 && !this.isGroupBus(b)).map(b => b.color as number));
        if(this.snakeMode()) {
            // SnakeLoop: còn người cùng màu trên vòng, hoặc vòng còn chỗ trống và người cùng màu đang ở hàng chờ
            if(this.ringSlots.some(c => c.humans.some(h => need.has(h.color)))) return true;
            let free = this.ringSlots.some(c => c.humans.length < this.humanPerRow);
            return free && this.snakeRows.some(r => r.humans.some(h => h && need.has(h.color)));
        }
        return this.ringSlots.some(r => r && r.humans.length && need.has(r.color));
    }

    // người trên các row sắp tới lối ra (1/4 vòng trước lối ra) — dùng cho tay hướng dẫn.
    // Map RingFeeder: người trên các row đang ở vùng chính diện.
    getFrontHumans(): Human[] {
        if(this.isFeeder()) return this.getFrontRows().reduce((acc, row) => acc.concat(row.humans), [] as Human[]);
        if(this.holeLine) return this.holeLine.humans();
        if(this.snakeMode() && this.ringSlots.length) {
            // SnakeLoop: người sắp tới (hoặc đang ở) 1 lối ra bất kỳ
            const reach = 1.5;
            let humans: Human[] = [];
            this.ringSlots.forEach((cell, i) => cell.humans.forEach((h, j) => {
                if(this.crowdEntering.has(h)) return;
                let d = this.crowdDis(i, j);
                if(this.ringExits.some(e => d >= e.range[0] - reach && d <= e.range[1])) humans.push(h);
            }));
            return humans;
        }
        if(!this.ringExit || !this.ringSlots.length) return [];
        const [a, b] = this.ringExit;
        const reach = this.line3DRing.totalLength * 0.25;
        let humans: Human[] = [];
        this.ringSlots.forEach((row, i) => {
            if(!row) return;
            let d = this.ringPathDis(this.ringSlotDis(i));
            let near = this.ringReverse ? d >= a && d <= b + reach : d >= a - reach && d <= b;
            if(near) humans.push(...row.humans);
        });
        return humans;
    }

    // ---- Ring + 2 hàng chờ (map RingFeeder) ----
    // Ring khép kín (map.ringLine2D) chia ringSlotCount slot cố định quay vòng; 2 hàng chờ (map.line2D /
    // map.line2D2) xếp row đứng yên, slot trống quay tới góc feed thì row đầu hàng chờ nhảy vào. Row ở
    // vùng chính diện cùng màu xe trong slot thì lên xe (checkBus).

    ringRows: HumanRow[] = [];
    leftQueue: HumanRow[] = [];
    rightQueue: HumanRow[] = [];
    leftLposes: Vec3[] = [];
    rightLposes: Vec3[] = [];
    pendingRows: ColorType[][] = [];
    // node chứa row trên ring / 2 hàng chờ (con của Human, không lưu vào scene)
    ringNode: Node = null;
    rowLeftNode: Node = null;
    rowRightNode: Node = null;
    // tâm ring (local theo ringNode) — row trên ring luôn quay mặt về đây
    ringCenter: Vec3 = v3();

    initFeederRing() {
        this.clearFeederRing();
        const m = this.map;
        if(!m.line2D || !m.line2D2 || !m.ringLine2D) {
            console.error("Game: map RingFeeder thiếu Line2D / Line2D2 / Ring Line2D trong GameMap");
            return;
        }
        this.linear.active = true;
        this.ringNode = this.createRowRoot("RingRows");
        this.rowLeftNode = this.createRowRoot("QueueLeft");
        this.rowRightNode = this.createRowRoot("QueueRight");
        this.ringCenter = this.getRingCenter();
        this.leftLposes = this.sampleLine(m.line2D, this.rowLineSpacing);
        this.rightLposes = this.sampleLine(m.line2D2, this.rowLineSpacing);
        this.slotOwner = [];
        this.leftAssigned = 0;
        this.rightAssigned = 0;

        let rowsData = this.buildRowChunks(this.data as ColorType[]);

        // Mỗi slot 0..ringSlotCount-1 LUÔN có 1 node cố định (kể cả chưa có người — row rỗng) nên
        // getSlotAngle()/updateRingSlots() không cần xử lý riêng slot null.
        for(let i = 0; i < this.ringSlotCount; i++) {
            let colors = rowsData.shift();
            let row: HumanRow;
            if(colors && colors.length > 0) {
                row = this.spawnRow(colors, this.ringNode, v3());
                this.activateRingHumans(row);
            } else {
                row = new HumanRow();
                row.node = new Node("Row");
                row.node.parent = this.ringNode;
                row.node._objFlags = CCObject.Flags.DontSave;
            }
            row.slotIndex = i;
            this.ringRows.push(row);
        }
        // Đặt vị trí/góc ban đầu ngay — tránh 1 frame đầu các row còn nằm ở (0,0,0).
        this.updateRingSlots(0);

        // Chỉ đẻ đúng số row vừa khít số vị trí lấy mẫu được trên mỗi hàng chờ, luân phiên 2 bên; phần
        // còn lại giữ trong pendingRows, mỗi khi 1 row hàng chờ được đưa vào ring (feedSlotFrom) mới đẻ
        // tiếp 1 row lấp chỗ trống cuối hàng đó. Hàng trái xếp người theo -Y, hàng phải theo +Y.
        this.pendingRows = rowsData;
        let sides = [
            { queue: this.leftQueue, lposes: this.leftLposes, offset: v3(0, -this.humanDis.y, 0), parent: this.rowLeftNode },
            { queue: this.rightQueue, lposes: this.rightLposes, offset: null as Vec3, parent: this.rowRightNode },
        ];
        let side = 0;
        while(this.pendingRows.length > 0
        && (this.leftQueue.length < this.leftLposes.length || this.rightQueue.length < this.rightLposes.length)) {
            let s = sides[side];
            side = 1 - side;
            if(s.queue.length >= s.lposes.length) continue;

            let colors = this.pendingRows.shift();
            let idx = s.queue.length;
            let pos = s.lposes[idx];
            let row = this.spawnRow(colors, s.parent, pos, s.offset);
            this.faceQueueRow(row, pos, idx > 0 ? s.lposes[idx - 1] : null, s.lposes[idx + 1] || null);
            this.orientQueueHumans(row);
            s.queue.push(row);
        }

        this.outsideHumans = this.getFrontHumans();
    }

    createRowRoot(name: string): Node {
        let n = new Node(name);
        n.parent = this.human;
        n._objFlags = CCObject.Flags.DontSave;
        return n;
    }

    // bỏ hết row của map RingFeeder (trả người về pool)
    clearFeederRing() {
        [this.ringNode, this.rowLeftNode, this.rowRightNode].forEach(n => {
            if(!n?.isValid) return;
            n.getComponentsInChildren(Human).forEach(h => pm?.despawn(h));
            n.destroy();
        });
        this.ringNode = this.rowLeftNode = this.rowRightNode = null;
        this.ringRows = [];
        this.leftQueue = [];
        this.rightQueue = [];
        this.pendingRows = [];
    }

    // tâm ring local theo ringNode: node Ring Origin của map, không có thì trung bình cộng các Point của ring
    getRingCenter(): Vec3 {
        let w = v3();
        let origin = this.map.ringOrigin;
        if(origin?.isValid) {
            w.set(origin.worldPosition);
        } else {
            let line = this.map.ringLine2D;
            line.init();
            line.points.forEach(p => w.add(p.worldPosition));
            if(line.points.length) w.multiplyScalar(1 / line.points.length);
        }
        return this.ringNode.inverseTransformPoint(v3(), w);
    }

    // Lấy startPinkRows row màu startPinkColor đầu tiên trong `rows` đặt vào các slot ring gần startPinkAngle nhất
    // (liền nhau) để lúc mới vào game ring có 1 dải cùng màu; các slot còn lại + hàng chờ giữ nguyên
    // thứ tự cũ. Số row tổng không đổi nên vẫn khớp sức chứa xe.
    placeStartPinkRows(rows: ColorType[]): ColorType[] {
        let n = this.ringSlotCount;
        let pink: ColorType[] = [];
        let others: ColorType[] = [];
        rows.forEach(c => {
            if(c == this.startPinkColor && pink.length < this.startPinkRows) pink.push(c);
            else others.push(c);
        });
        if(pink.length == 0 || n <= 0) return rows;

        let slots = Array.from({ length: n }, (_, i) => i)
            .sort((a, b) => this.angleDist(this.getSlotAngle(a), this.startPinkAngle)
                          - this.angleDist(this.getSlotAngle(b), this.startPinkAngle))
            .slice(0, Math.min(pink.length, n));
        let ring: ColorType[] = [];
        for(let i = 0; i < n; i++) {
            ring.push(slots.includes(i) ? pink.pop() : others.shift());
        }
        return [...ring.filter(c => c !== undefined), ...others];
    }

    buildRowChunks(data: ColorType[]): ColorType[][] {
        return data.map(color => Array(this.humanPerRow).fill(color));
    }

    // `perHumanOffset`: khoảng dịch (cục bộ) giữa người thứ i và i+1 trong row, mặc định dọc +Y
    // (row trên ring và hàng phải). Hàng trái truyền v3(0, -humanDis.y, 0) để người xếp theo -Y.
    spawnRow(colors: ColorType[], parent: Node, localPos: Vec3, perHumanOffset: Vec3 = null): HumanRow {
        let row = new HumanRow();
        row.color = colors[0];
        let offset = perHumanOffset || v3(0, this.humanDis.y, 0);

        row.node = new Node("Row");
        row.node.parent = parent;
        row.node._objFlags = CCObject.Flags.DontSave;
        row.node.position = localPos;

        let n = colors.length;
        colors.forEach((c, i) => {
            let human = pm.spawnType<Human>(PoolType.Human);
            human.node.parent = row.node;
            human.node._objFlags = CCObject.Flags.DontSave;
            human.init(c, v2(), 0);
            human.node.position = this.rowLocalPos(i, n, offset);
            this.showHuman(human);
            // lúc chạy game người hiện 3D ngay (Ring3D cũng vậy vì người chạy luôn); người đứng yên
            // trên hàng chờ không gọi run() nên phải tự chuyển, không thì giữ sprite 2D tới lúc di chuyển
            if(!EDITOR_NOT_IN_PREVIEW) {
                human.show3D();
                human.idle();
            }
            this.humans.push(human);
            (this.colorHumans[human.color] = this.colorHumans[human.color] || []).push(human);
            human.row = row;
            row.humans.push(human);
        });
        return row;
    }

    // Vị trí local của người thứ i trong row n người, xếp theo `offset` mỗi bước. rowCentered:
    // dời cả dãy lùi nửa chiều dài để TÂM row (không phải người 0) trùng gốc row — gốc row luôn
    // đặt đúng trên path (ring/hàng chờ) nên người nằm giữa lòng đường thay vì dồn về 1 mép.
    rowLocalPos(i: number, n: number, offset: Vec3): Vec3 {
        let k = this.rowCentered ? i - (n - 1) * 0.5 : i;
        return offset.clone().multiplyScalar(k);
    }

    // Lấy mẫu trên ringLine2D tại 1 ratio (0-1) bất kỳ dọc path, khép kín (qua 1 thì vòng lại từ
    // đầu — path cần điểm cuối trùng điểm đầu để không hụt ở mốc nối). Trả về LOCAL theo ringNode.
    ringPointAt(ratio: number): Vec3 {
        ratio = ((ratio % 1) + 1) % 1;
        let line = this.map.ringLine2D;
        line.init();
        let p = line.getPositionByRatio(ratio).pos;
        return this.ringNode.inverseTransformPoint(v3(), p);
    }

    // Tính góc z (độ) để đứng ở `fromPos` thì hướng về phía `target` (cùng hệ toạ độ cha).
    // `extraAngle`: lệch thêm cục bộ (độ) sau khi đã hướng về target.
    computeFacingAngle(fromPos: Vec3, target: Vec3, extraAngle: number = 0): number {
        let dir = target.clone().subtract(fromPos);
        return toDegree(Math.atan2(dir.y, dir.x)) - 90 + extraAngle;
    }

    faceTowards(row: HumanRow, fromPos: Vec3, target: Vec3, extraAngle: number = 0) {
        row.node.eulerAngles = v3(0, 0, this.computeFacingAngle(fromPos, target, extraAngle));
    }

    // Row trên hàng chờ hướng về row phía trước nó (gần ring hơn). Row đầu tiên (không có prevPos)
    // suy ra hướng từ row kế tiếp (nextPos) theo chiều ngược lại. Lệch thêm 90° cục bộ.
    faceQueueRow(row: HumanRow, fromPos: Vec3, prevPos: Vec3 | null, nextPos: Vec3 | null = null) {
        let target = prevPos
            || (nextPos && fromPos.clone().add(fromPos.clone().subtract(nextPos)))
            || fromPos.clone().add(v3(0, 1, 0));
        this.faceTowards(row, fromPos, target, 90);
    }

    // Người trên ring: bật chạy. row.node đã hướng vào tâm ring (updateRingSlots) — lệch thêm 90°
    // cục bộ để người hướng tiếp tuyến thay vì hướng vào tâm.
    activateRingHumans(row: HumanRow) {
        row.humans.forEach(h => {
            h.node.eulerAngles = v3(0, 0, 90);
            h.setMoving(!EDITOR_NOT_IN_PREVIEW);
        });
    }

    // Người trên hàng chờ: lệch cục bộ -90° so với hướng của row, đứng yên.
    orientQueueHumans(row: HumanRow) {
        row.humans.forEach(h => {
            h.node.eulerAngles = v3(0, 0, -90);
        });
    }

    // Góc tuyệt đối của slot i, tính thẳng từ index cố định + ringProgress hiện tại (0..1) — không phụ
    // thuộc trạng thái row/tween nào nên luôn nhất quán, không thể lệch/trôi.
    getSlotAngle(slotIndex: number): number {
        if(this.ringSlotCount == 0) return 0;
        let dir = this.ringReverse ? -1 : 1;
        let a = (slotIndex / this.ringSlotCount) * 360 + dir * this.ringProgress * 360 + this.ringAngleOffset;
        return ((a % 360) + 360) % 360;
    }

    // So khoảng [min, max] có xử lý khoảng CẮT QUA mốc 0/360 (VD min=350, max=10).
    isInAngleRange(a: number, min: number, max: number): boolean {
        a = ((a % 360) + 360) % 360;
        min = ((min % 360) + 360) % 360;
        max = ((max % 360) + 360) % 360;
        if(min <= max) return a >= min && a <= max;
        return a >= min || a <= max;
    }

    // Khoảng cách góc ngắn nhất giữa 2 góc (0-360), có xử lý vòng qua mốc 0/360.
    angleDist(a: number, b: number): number {
        let d = Math.abs(a - b);
        return Math.min(d, 360 - d);
    }

    // Cửa sổ chính diện có thể chứa nhiều row cùng lúc — trả về hết để checkBus() dò đủ.
    getFrontRows(): HumanRow[] {
        if(!this.ringNode) return [];
        let rows: HumanRow[] = [];
        for(let i = 0; i < this.ringRows.length; i++) {
            let row = this.ringRows[i];
            if(!row || row.moving) continue;
            if(this.isInAngleRange(this.getSlotAngle(i), this.ringFrontAngleMin, this.ringFrontAngleMax)) {
                rows.push(row);
            }
        }
        return rows;
    }

    sampleLine(line2D: Line2D, spacing: number): Vec3[] {
        line2D.init();
        let amount = Math.max(1, Math.floor(line2D.totalLength / spacing));
        let poses: Vec3[] = [];
        for(let i = 0; i < amount; i++) {
            let p = line2D.getPositionByRatio(i/amount).pos;
            poses.push(this.human.inverseTransformPoint(v3(), p));
        }
        poses.reverse();
        return poses;
    }

    // Đặt vị trí/góc TUYỆT ĐỐI cho từng slot trên ring mỗi frame: ringProgress tăng dần liên tục, vị trí
    // mỗi slot = hàm số của (index cố định, ringProgress) nên không tích luỹ sai số theo thời gian.
    updateRingSlots(deltaTime: number) {
        if(!this.ringNode?.isValid || this.ringSlotCount == 0) return;
        this.ringProgress = (this.ringProgress + deltaTime / this.ringRevolveSeconds) % 1;
        let dir = this.ringReverse ? -1 : 1;
        for(let i = 0; i < this.ringRows.length; i++) {
            let row = this.ringRows[i];
            if(!row || row.moving) continue;
            let pos = this.ringPointAt(i / this.ringSlotCount + dir * this.ringProgress);
            row.node.position = pos;
            row.node.eulerAngles = v3(0, 0, this.computeFacingAngle(pos, this.ringCenter));
        }
    }

    isEmptySlot(i: number): boolean {
        let row = this.ringRows[i];
        return !!row && !row.moving && row.humans.length == 0;
    }

    // Gom các slot rỗng liền kề (có xử lý vòng qua mốc đầu/cuối vì ring khép kín) thành từng khoảng.
    // Bắt đầu quét ngay SAU 1 slot không rỗng để 1 khoảng không bị cắt đôi ở mốc index 0/n-1.
    getEmptyGaps(): number[][] {
        let n = this.ringRows.length;
        let gaps: number[][] = [];
        if(n == 0) return gaps;

        let start = 0;
        for(let i = 0; i < n; i++) {
            if(!this.isEmptySlot(i)) { start = (i + 1) % n; break; }
        }

        let visited = new Array(n).fill(false);
        for(let k = 0; k < n; k++) {
            let i = (start + k) % n;
            if(visited[i] || !this.isEmptySlot(i)) continue;
            let gap: number[] = [];
            let j = i;
            while(!visited[j] && this.isEmptySlot(j)) {
                visited[j] = true;
                gap.push(j);
                j = (j + 1) % n;
            }
            gaps.push(gap);
        }
        return gaps;
    }

    // Mỗi slot trống được gán CỐ ĐỊNH cho 1 bên (slotOwner) từ lúc trống tới lúc được feed. Trong 1 khoảng
    // trống liền nhau, slot kề nhau gán xen kẽ trái/phải; slot đầu tiên của khoảng gán cho bên đang được
    // gán ít hơn → tổng thể 50/50. Bên nào hết người thì bên kia lấy luôn slot đó.
    // (leftFeedAngle/rightFeedAngle ± tolerance quyết định THỜI ĐIỂM feed.)
    slotOwner: ('L' | 'R')[] = [];
    leftAssigned: number = 0;
    rightAssigned: number = 0;
    assignSlot(i: number, owner: 'L' | 'R') {
        this.slotOwner[i] = owner;
        if(owner == 'L') this.leftAssigned++;
        else this.rightAssigned++;
    }
    tryFeedEmptySlots() {
        let n = this.ringRows.length;
        for(let i = 0; i < n; i++) {
            if(!this.isEmptySlot(i)) this.slotOwner[i] = undefined;
        }
        this.getEmptyGaps().forEach(gap => {
            let first = gap.findIndex(i => this.slotOwner[i]);
            if(first < 0) {
                first = 0;
                this.assignSlot(gap[0], this.leftAssigned <= this.rightAssigned ? 'L' : 'R');
            }
            // lan ra 2 phía từ slot đã có chủ, slot kề nhau khác bên nhau
            for(let k = first + 1; k < gap.length; k++) {
                if(!this.slotOwner[gap[k]]) this.assignSlot(gap[k], this.slotOwner[gap[k - 1]] == 'L' ? 'R' : 'L');
            }
            for(let k = first - 1; k >= 0; k--) {
                if(!this.slotOwner[gap[k]]) this.assignSlot(gap[k], this.slotOwner[gap[k + 1]] == 'L' ? 'R' : 'L');
            }
        });

        for(let i = 0; i < n; i++) {
            if(!this.isEmptySlot(i)) continue;
            let a = this.getSlotAngle(i);
            let owner = this.slotOwner[i];
            let leftOk = owner == 'L' || this.rightQueue.length == 0;
            let rightOk = owner == 'R' || this.leftQueue.length == 0;
            if(leftOk && this.leftQueue.length > 0
            && this.angleDist(a, this.leftFeedAngle) <= this.leftFeedAngleTolerance) {
                this.feedSlotFrom(this.leftQueue, this.leftLposes, i);
            } else if(rightOk && this.rightQueue.length > 0
            && this.angleDist(a, this.rightFeedAngle) <= this.rightFeedAngleTolerance) {
                this.feedSlotFrom(this.rightQueue, this.rightLposes, i);
            }
        }
    }

    // ringRow (this.ringRows[slotIndex]) là node CỐ ĐỊNH, chỉ có NGƯỜI được chuyển từ feederRow (đầu hàng
    // chờ) vào bên trong nó. Người được add ngay vào ringRow.node (addToParent giữ world pos/rot) rồi tween
    // tới chỗ trong row, nên tự bám theo ring đang quay suốt lúc tween.
    feedSlotFrom(queue: HumanRow[], lposes: Vec3[], slotIndex: number) {
        let feederRow = queue.shift();
        if(!feederRow) return;

        let ringRow = this.ringRows[slotIndex];
        if(!ringRow) return;

        // chặn feed đè lần 2 lên cùng slot / checkBus lấy người lúc đang dở dang
        ringRow.moving = true;

        let duration = 0.2;
        let humans = feederRow.humans;
        let doneCount = 0;

        // Row rỗng thì finalize ngay, tránh ringRow.moving kẹt mãi true.
        if(humans.length == 0) {
            ringRow.humans = humans;
            ringRow.color = feederRow.color;
            feederRow.node.destroy();
            ringRow.moving = false;
        }

        humans.forEach((h, i) => {
            Ulis.addToParent(h.node, ringRow.node);
            h.row = ringRow;
            h.setMoving(true);

            let targetAngle = nearestAngle(90, h.node.eulerAngles.z);

            tween(h.node)
            .to(duration, {
                position: this.rowLocalPos(i, humans.length, v3(0, this.humanDis.y, 0)),
                eulerAngles: v3(0, 0, targetAngle),
            })
            .call(() => {
                doneCount++;
                // Chỉ finalize khi TẤT CẢ người trong row đã tween xong.
                if(doneCount == humans.length) {
                    ringRow.humans = humans;
                    ringRow.color = feederRow.color;
                    this.activateRingHumans(ringRow);
                    feederRow.node.destroy();
                    ringRow.moving = false;
                }
            })
            .start();
        });

        // Các row còn lại trong hàng chờ dịch lên lấp chỗ trống: bật chạy lúc di chuyển, xong thì idle.
        queue.forEach((r, i) => {
            let target = lposes[i] || r.node.position;
            this.faceQueueRow(r, target, i > 0 ? lposes[i - 1] : null, lposes[i + 1] || null);
            r.humans.forEach(h => h.setMoving(true));
            tween(r.node)
            .to(0.4, { position: target })
            .call(() => {
                r.humans.forEach(h => h.setMoving(false));
            })
            .start();
        });

        // Còn dữ liệu chưa dùng thì đẻ thêm 1 row mới lấp đúng chỗ trống cuối hàng chờ vừa dịch ra.
        if(this.pendingRows.length > 0 && queue.length < lposes.length) {
            let colors = this.pendingRows.shift();
            let idx = queue.length;
            let pos = lposes[idx];
            let isLeft = queue === this.leftQueue;
            let offset = isLeft ? v3(0, -this.humanDis.y, 0) : null;
            let newRow = this.spawnRow(colors, isLeft ? this.rowLeftNode : this.rowRightNode, pos, offset);
            this.faceQueueRow(newRow, pos, idx > 0 ? lposes[idx - 1] : null, lposes[idx + 1] || null);
            this.orientQueueHumans(newRow);
            queue.push(newRow);
        }
    }

    // ring kín (mọi slot đều có người) — điều kiện thua của map RingFeeder
    isRingFull(): boolean {
        if(this.ringRows.length == 0) return false;
        return this.ringRows.every(r => r && r.humans.length > 0);
    }

    // xe trong slot lấy người từ các row đúng màu đang ở vùng chính diện (tối đa bus.remain người)
    checkBus(bus: Bus): Human[] {
        let humans: Human[] = [];
        if(bus.moving) return humans;

        let color = bus.color;
        let r = bus.remain;
        if(r == 0) return humans;

        for(let frontRow of this.getFrontRows().filter(row => row.color == color)) {
            if(r <= 0) break;
            let iHumans = [...frontRow.humans];
            let h = iHumans[0];
            while(h && !h.bus && h.color == color
            && r > 0 && iHumans.length > 0 && !bus.humans.includes(h)) {
                iHumans.shift();
                humans.push(h);
                h.bus = bus;
                h.pTween?.stop();
                h.rTween?.stop();
                r--;
                h = iHumans[0];
            }
        }

        bus.remain = r;

        if(humans.length > 0) {
            bus.packing = true;
            bus.pHumans = bus.pHumans.concat(humans);
            humans.forEach(h => {
                Ulis.addToParent(h.node, this.human);
                this.moveHuman(h, bus);
            });
        }

        return humans;
    }

    // map RingFeeder: đổ row từ hàng chờ vào slot trống, xe trong slot lấy người ở vùng chính diện
    boardFeederRing() {
        this.tryFeedEmptySlots();
        this.outsideHumans = this.getFrontHumans();
        let humans: Human[] = [];
        this.slots.map(s => s.bus).filter(b => b && !this.isGroupBus(b)).forEach(b => {
            humans = humans.concat(this.checkBus(b));
        });
        if(humans.length > 0) this.removeHumans(humans);
    }

    printData() {        
        const sizes = [
            [0, 0, 0.4, 1],
            [0, 0, 0.4, 0.8],
            [0, 0, 0.35, 0.75],
        ];
        let splits = [10, 6, 4]
        let data = {
            data: []
        };
        this.buses.forEach(b => {
            let color = b.color;
            let rs = splitSum(b.seats.length, splits);
            // data.data.push([color, b.seats.length, rs.r]);
            let index = splits.indexOf(b.seats.length);
            if(!this.sumBus[index]) this.sumBus[index] = 0;
            this.sumBus[index] ++;
            if(!this.sumHuman[color]) this.sumHuman[color] = [color, 0, 0, 0];
            this.sumHuman[color][index + 1] ++;
        })
        this.sumHuman = this.sumHuman.filter(s => s);

        const sumHuman = this.sumHuman;
        const sumBus = this.sumBus;
        let levelData = {
            sizes, splits, sumHuman, sumBus
        }
        console.log("Human colors");
        console.log(data);
        
        

        console.log("Level Data");        
        console.log(JSON.stringify(levelData));     

    }

    // Trả về mảng phẳng ColorType, mỗi phần tử đại diện màu của 1 ROW (humanPerRow người) —
    // khớp định dạng LinearHumanData mới (buildRowChunks không còn gom nhóm nữa, 1 entry = 1 row).
    // Mỗi xe giờ cần seats.length * humanPerRow người (Bus.totalSeats) nên đúng seats.length
    // row-entry là đủ (1 row-entry = humanPerRow người), không cần chia/dư như trước nữa.
    getHumanDataFromBuses(): ColorType[] {
        let data: ColorType[] = [];
        this.buses.forEach(b => {
            if(this.isGroupBus(b)) return;
            for(let i = 0; i < b.seats.length; i++) {
                data.push(b.color);
            }
        })
        // 1 entry = 1 row = humanPerRow người = đúng 1 ghế, không nhân thêm (trước nhân 4 → thừa
        // gấp 4 số người xe chở được).
        return Ulis.shuffleArray(data);
    }

    // người rời ring đi lên xe: bỏ khỏi danh sách + khỏi row (kèm làn của nó)
    removeHuman(human: Human) {
        this.dropHuman(human);

        let row: RingRow | HumanRow = human.row;
        if(row) {
            let j = row.humans.indexOf(human);
            if(j >= 0) {
                row.humans.splice(j, 1);
                if(row instanceof RingRow) row.lanes.splice(j, 1);
            }
        }
        human.row = null;
        if(this.isFeeder()) this.outsideHumans = this.getFrontHumans();

        this.movingHumans.push(human);
    }

    removeHumans(humans: Human[]) {
        humans.forEach(h => this.removeHuman(h));
        this.tryFeedEmptySlots();
    }

    getHumansAround(human: Human) {
        return getNeightbors(human.index, this.humanSize).map(v => this.iHuman(v)).filter(h => h);
    }

    getOutside(human: Human, available: Human[]) {
        let neighbors = this.getOutsideHuman(human, available);
        let n = neighbors[0];
        if(n) {
            available.push(n);
            return this.getOutside(n, available);
        } else {
            return available;
        }
    }

    getOutsideHuman(human: Human, available: Human[]) {
        let neighbors = this.getHumansAround(human);
        neighbors = neighbors.filter(h => !available.includes(h)).filter(h => {
            let n = this.getHumansAround(h);
            if(!h.cachedPath && human.cachedPath) {
                h.cachedPath = [human.index.clone() ,...human.cachedPath]
            }
            return n.length < 4;
        })
        return neighbors;
    }
    
    initPaths() {
        

        let iSize = this.humanSize.clone().add(v2(2, 2));
        let empties = this.empties.map(v => v.add(v2(1, 1)))
        let sides: Vec2[] = [];
        for (let i = 0; i < iSize.x; i++) {
            sides.push(v2(i, 0), v2(i, iSize.y - 1));
        }
        for (let i = 1; i < iSize.y - 1; i++) {
            sides.push(v2(0, i), v2(iSize.x - 1, i));  
        }
        let dest = v2(Math.floor(iSize.x / 2));
        empties.push(...sides);
        let paths: any = [];
        this.outsideHumans.forEach((h, i) => {
            let s = h.index.clone().add2f(1, 1);
            let e = [...empties, s];
            let astar = new AStar(e);
            h.cachedPath = Ulis.simplifyPath(astar.find(s, dest)).map(v => v.clone().add2f(-1, -1));
            paths.push([h.index.x, h.index.y, h.cachedPath.map(v => [v.x, v.y])]);
        })

        console.log("Human Data");        
        console.log(JSON.stringify(this.data));

        console.log("Cached paths");        
        console.log(JSON.stringify(paths));

    }

    debugPos(index: Vec2) {
        let human = pm.spawnType<Human>(PoolType.Human);
        let iColor = ColorType.White;
        human.init(iColor, v2());
        human.node.parent = this.human;
        human.node.position = this.getPos(index);
        // human.node.worldPosition = this.getWPos(index);
        human.node._objFlags = CCObject.Flags.DontSave 
        | CCObject.Flags.HideInHierarchy;
    }

    getPos(index: Vec2) {
        let dt = this.validOffset();
        // let mul = 1;
        // if(index.x < 0) {
        //     index.x -= mul;
        // }
        // if(index.x >= this.humanSize.x) {
        //     index.x += mul;
        // }
        // if(index.y < 0) {
        //     index.y -= mul;
        // }
        // if(index.y >= this.humanSize.y) {
        //     index.y += mul;
        // }
        let x = index.x;
        if(x < 0) {
            x = -2;
        } else if (x > this.humanSize.x - 1) {
            x = this.humanSize.x + 1;
        }
        let y = index.y;
        if(y < 0) {
            y = -2;
        }
        let rs = v3(dt.x + x, dt.y + y).multiply3f(this.humanDis.x, this.humanDis.y, 1);
        return rs;
    }
    getWPos(index: Vec2) {
        let lpos = this.getPos(index);
        return Ulis.getWpos(lpos, this.human);
    }

    angleMode: number = 0;
    
    initTouch() {
        this.touchNode = this.touch.getComponentInChildren(Sprite).node;
        this.touchNode.on(Node.EventType.TOUCH_START, this.onTouchStart, this);
        if(this.tool) {
            input.on(Input.EventType.KEY_DOWN, (event: EventKeyboard) => {
                if(event.keyCode == KeyCode.KEY_A) {
                    this.angleMode ++; 
                    if(this.angleMode > 2) this.angleMode = 0;
                    console.log("Angle mode", this.angleMode);
                    
                } else if(event.keyCode == KeyCode.SPACE) {
                    this.saveBusData = true;
                }
            });
        }
    }

    offTouch() {
        this.touchNode.off(Node.EventType.TOUCH_START, this.onTouchStart, this);
    }

    onTouchStart(event: EventTouch) {
        let pos = event.getLocation();

        let rayOrigin: Vec3 = ui.wCamera.screenToWorld(v3(pos.x, pos.y, 0));
        let rayDir: Vec3 = ui.wCamera.node.forward.clone().normalize();

        // bắn tia vào khối thân thật của từng xe (cả nóc lẫn hông), xe nào tia chạm trước (gần camera nhất) thì nhận click
        let box: Bus = null;
        let bestDist = Infinity;
        this.buses.forEach(b => {
            if(!b?.isValid) return;
            let pick = b.getPickBox();
            if(!pick) return;
            let [mn, mx] = pick;
            let o = b.node.inverseTransformPoint(v3(), rayOrigin);
            let d = b.node.inverseTransformPoint(v3(), rayOrigin.clone().add(rayDir)).subtract(o);
            let hit = Ulis.rayBox(o, d, mn, mx);
            if(hit === null) return;
            let dist = Vec3.distance(rayOrigin, Ulis.getWpos(o.add(d.multiplyScalar(hit)), b.node));
            if(dist < bestDist) {
                bestDist = dist;
                box = b;
            }
        });

        if(box && !box.moving) {
            // console.log(box.node.name);            
            this.onBox(box);
        }      
        this.firstMove();  
    }

    onTool(bus: Bus) {
        if(this.angleMode == 0) {
            bus.angle180 = true;
        } else if(this.angleMode == 1) {
            bus.angle90 = true;
        } else if(this.angleMode == 2) {
            bus.noramlAngle = true;
        }
    }

    // silent: chỉ tính box.obstascles (dùng khi Save Bus Data) — không xoay xe tool, không phát tiếng.
    onBox(box: Bus, silent: boolean = false) {
        // xe bị bấm luôn chuyển động (chạy / va / rung / xoay ở tool) -> ra khỏi ảnh chụp, thành xe 3D
        if(!silent) this.busImpostor?.makeLive(box);

        if(this.tool && !silent) {
            this.onTool(box);
            return;
        }


        if(!silent) sm?.playSound(SoundType.Click);
        let nearest: Vec2 = null;
        let rootNearest: Vec2 = null;
        let points: Vec3[] = [];

        let root = box.node.getWorldPosition();

        let rect3 = box.getRect3();
        let normal = box.node.right.clone().normalize();
        let rootLeft = root.clone().add(normal.clone().negative().multiplyScalar(rect3.width * 0.4));
        let rootRight = root.clone().add(normal.clone().multiplyScalar(rect3.width * 0.4));
        
        rootLeft = this.bound.node.inverseTransformPoint(v3(), rootLeft);
        rootRight = this.bound.node.inverseTransformPoint(v3(), rootRight);
        
        let up = box.node.up.clone().normalize();
        const invRot = this.bound.node.getWorldRotation();
        Quat.invert(invRot, invRot);
        up = Vec3.transformQuat(v3(), up, invRot);

        this.buses = this.buses.filter(b => b?.isValid);
        let buses = this.buses.filter(b => b != box);
        let z: Number[] = [];
        let index = 0;
        buses.forEach((b, i) => {

            let iBus = buses[i];

            // let wrot = bus.node.getWorldRotation();
            // const parentRot = this.bound.node.worldRotation.clone();
            // Quat.invert(parentRot, parentRot);

            // const localRot = new Quat();
            // Quat.multiply(localRot, parentRot, wrot);

            let bUp = iBus.node.up.clone();
            bUp = Vec3.transformQuat(v3(), bUp, invRot);

            let angle = -Math.atan2(bUp.x, bUp.y);
            angle = toDegree(angle);
            z.push(angle);

            let ws = this.bound.node.getWorldScale();

            let r = b.getRect3();
            let ct = v3(r.x + r.width/2, r.y + r.height/2, r.z + r.depth/2);
            let sz = v3(r.width, r.height, r.depth);
            ct = this.bound.node.inverseTransformPoint(v3(), ct);
            sz = sz.multiply3f(1/ws.x, 1/ws.y, 1/ws.z);            
            let rt = rect(ct.x - sz.x/2, ct.y - sz.y/2, sz.x, sz.y);

            let pLeft = Ulis.rayRectPoint(v2(rootLeft.x, rootLeft.y), v2(up.x, up.y), rt, angle);
            let pRight = Ulis.rayRectPoint(v2(rootRight.x, rootRight.y), v2(up.x, up.y), rt, angle);

            if (pLeft) {
                points.push(ct);
                if (!nearest) {
                    nearest = pLeft;
                    rootNearest = v2(rootLeft.x, rootLeft.y);
                    index = i;
                } else {
                    let d1 = Vec2.distance(pLeft, v2(rootLeft.x, rootLeft.y));
                    let d2 = Vec2.distance(nearest, rootNearest);
                    if (d1 < d2) {
                        nearest = pLeft;
                        rootNearest = v2(rootLeft.x, rootLeft.y);
                        index = i;
                    }
                }
            }

            if (pRight) {
                points.push(ct);
                if (!nearest) {
                    nearest = pRight;
                    rootNearest = v2(rootRight.x, rootRight.y);
                    index = i;
                } else {
                    let d1 = Vec2.distance(pRight, v2(rootRight.x, rootRight.y));
                    let d2 = Vec2.distance(nearest, rootNearest);
                    if (d1 < d2) {
                        nearest = pRight;
                        rootNearest = v2(rootRight.x, rootRight.y);
                        index = i;
                    }
                }
            }

            if(pLeft || pRight) {
                if(!box.obstascles.includes(iBus.node)) box.obstascles.push(iBus.node);
            }
        });       
    
        if(EDITOR_NOT_IN_PREVIEW || silent) return;


        if(points.length == 0) {
            let slot = this.slots.find(s => !s.bus);
            if(slot) {
                box.setSlot(slot);
                this.onMove(box);                
            } else {
                box.onNoSlot();
                // sm.playSound(SoundType.Collide);
            }
        } else {
            let obstacle = buses[index];
            let n3 = v3(nearest.x, nearest.y, 0);
            let r3 = v3(rootNearest.x, rootNearest.y, 0);

            n3 = Ulis.getWpos(n3, this.bound.node);
            r3 = Ulis.getWpos(r3, this.bound.node);

            this.onObstacle(box, obstacle, n3, r3);
        }
    }

    onMove(box: Bus) {
        box.blockeds.forEach(b => {
            if(!b) return;
            try {
                let bus = b.getComponent(Bus);
                if(bus) bus.obstascles.splice(bus.obstascles.indexOf(box.node), 1);                
            } catch (error) {
                console.log(error);                
            }
        })
        box.blockeds = [];
        this.onTutBus(box);
        let nearest: Vec3 = null;
        let rootNearest: Vec3 = null;
        let points: Vec3[] = [];

        let up = box.node.up.clone().normalize();
        let root = box.node.getWorldPosition();
        root = this.bound.node.inverseTransformPoint(v3(), root);
        // xe ở cột sát mép màn hình nằm ngoài 4 điểm biên -> tia chạy không cắt biên, xe đứng im. Nới biên ra cho bao được xe.
        this.bound.expandToFit(root, 0.5);
        const invRot = this.bound.node.getWorldRotation();
        Quat.invert(invRot, invRot);
        up = Vec3.transformQuat(v3(), up, invRot);
        
        let ps = [...this.bound.points];
        let node: Node = null;
        let node2: Node = null;
        let top: boolean = false;
        this.bound.points.forEach((o, i) => {
            let next = ps[(i + 1) % ps.length];
            let p0 = o.getWorldPosition();
            let p1 = next.getWorldPosition();

            p0 = this.bound.node.inverseTransformPoint(v3(), p0);
            p1 = this.bound.node.inverseTransformPoint(v3(), p1);

            let pt = Ulis.rayLinePoint(v2(root.x, root.y), v2(up.x, up.y), 
            v2(p0.x, p0.y), v2(p1.x, p1.y));

            if(pt) {
                let point = v3(pt.x, pt.y, 0);
                points.push(point);
                if(!nearest) {
                    nearest = point;
                    rootNearest = root;

                    // p0 or p1 nearer to nearest
                    let n0 = p0.clone().subtract(nearest).length();
                    let n1 = p1.clone().subtract(nearest).length();
                    node = n0 < n1 ? o : next;
                    node2 = n0 < n1 ? next : o;
                    top = i == ps.length - 1;

                }
                else {
                    let d1 = rootNearest.clone().subtract(nearest).length();
                    let d2 = rootNearest.clone().subtract(point).length();
                    if(d2 < d1) {
                        nearest = point;
                        rootNearest = root;

                        // p0 or p1 nearer to nearest
                        let n0 = p0.clone().subtract(nearest).length();
                        let n1 = p1.clone().subtract(nearest).length();
                        node = n0 < n1 ? o : next;
                        node2 = n0 < n1 ? next : o;
                        top = i == ps.length - 1;
                    }
                }
            }
        });

        if(points.length == 0) {
            // không tìm được đường: trả slot lại, nếu không người trên ring sẽ lên "xe ma" đang đứng im giữa bãi
            console.warn("No bound", box.node.name);
            box.setSlot(null);
        } else {
            nearest = Ulis.getWpos(nearest, this.bound.node);
            this.onBound(box, nearest, node, node2, top);
        }
    }

    
    onBound(bus: Bus, nearest: Vec3, node: Node, node2: Node, top: boolean) {
        bus.moving = true;
        bus.smoking();        
        let p = [...this.bound.points];
        let index = p.indexOf(node);
        let points: Vec3[] = [];
        if(!top) {
            if(index < p.length/2) {
                let ps = p.slice(0, index + 1).reverse();
                points = ps.map(o => o.getWorldPosition());
                if(ps.includes(node2)) {
                    points.shift();
                }
            } else {
                let ps = p.slice(index);
                points = ps.map(o => o.getWorldPosition());
                if(ps.includes(node2)) {
                    points.shift();
                }
            }
        }
        points.unshift(nearest)

        let euler = bus.node.eulerAngles.clone();
        if(euler.z < 0) {
            euler.z += 360;
        }
        bus.node.eulerAngles = euler;

        let sp = this.getSlotPoint(bus.slot);
        let sl = bus.slot.node.getWorldPosition();

        bus.slotTurn = sp.clone();

        // points.push(sp);

        this.buses = this.buses.filter(b => b != bus);

        Ulis.moveToPoints(bus.node, points, () => {
            let time = Ulis.moveTo(bus.node, sp, () => {
                Ulis.moveTo(bus.node, sl, () => {
                    bus.smokint();
                    // Ring3D: người lên xe ở lối ra của ring (checkRingExit); RingFeeder: lấy luôn người ở vùng chính diện
                    bus.onSlot();
                    // xe có nhóm khách riêng: gọi cả nhóm lên xe, không lấy người từ ring
                    if(this.isGroupBus(bus)) {
                        this.group.board(bus);
                    } else if(this.isFeeder()) {
                        let humans = this.checkBus(bus);
                        if(humans.length > 0) this.removeHumans(humans);
                    }
                }, this.busSpeed, true, null, 0.3);
            }, this.busSpeed, true, null, 0.3);
            let paScale = this.bus.getScale();
            let mul = 1.5;
            // cỡ trong slot cố định, không phụ thuộc busScale
            let scale = v3(mul/paScale.x, mul/paScale.y, mul/paScale.z);
            tween(bus.node)
            .to(time * 0.2, {scale: scale})
            .start();
        }, this.busSpeed, true, null, 0.3);

    }

    getSlotPoint(slot: Slot) {
        let root = slot.node.getWorldPosition();
        let up = slot.node.up.clone().negative().normalize();
        root = this.bound.node.inverseTransformPoint(v3(), root);

        const invRot = this.bound.node.getWorldRotation();
        Quat.invert(invRot, invRot);
        up = Vec3.transformQuat(v3(), up, invRot);

        let ps = [...this.bound.points];
        let p0 = ps[0].getWorldPosition();
        let p1 = ps[ps.length - 1].getWorldPosition();

        p0 = this.bound.node.inverseTransformPoint(v3(), p0);
        p1 = this.bound.node.inverseTransformPoint(v3(), p1);

        let pt = Ulis.rayLinePoint(v2(root.x, root.y), v2(up.x, up.y), 
        v2(p0.x, p0.y), v2(p1.x, p1.y));
        
        return Ulis.getWpos(v3(pt.x, pt.y, 0), this.bound.node);
    }

    onObstacle(box: Bus, obstacle: Bus, nearest: Vec3, rootNearest: Vec3) {
        this.checkTut();
        // xe bị va sẽ rung -> thành xe 3D
        if(obstacle) this.busImpostor?.makeLive(obstacle);
        box.moving = true;
        let dpos = box.node.getWorldPosition();
        let root = box.node.getWorldPosition();
        let dir = nearest.clone().subtract(rootNearest);
        let des = root.clone().add(dir);

        let rect3 = box.getRect3();
        des = des.add(box.node.up.negative()
        .multiplyScalar(rect3.height / 2));

        box.smoking();
        Ulis.moveTo(box.node, des, () => {
            box.shake();
            obstacle?.shake();
            this.spawnColliding(nearest);
            sm.playSound(SoundType.Collide);
            box.smokint();
            Ulis.moveTo(box.node, dpos, () => {
                box.moving = false;
            }, this.busSpeed);
        }, this.busSpeed)
    }


    spawnColliding(pos: Vec3) {
        let lpos = this.node.inverseTransformPoint(v3(), pos);
        let col = pm.spawn(PoolType.VFX);
        col.node.parent = this.node;
        col.node.position = lpos;
        let vfx = col.getComponentInChildren(ParticleSystem);
        vfx.clear();
        vfx.play();
        setTimeout(() => {
            pm.despawn(col);
        }, 2000);
    }

    // ring hết đường cứu: Ring3D = không row nào cùng màu xe đang chờ; RingFeeder = ring kín người
    ringStuck() {
        // HoleLine: người luôn ra thêm, chỉ thua khi đầu hàng chạm hố
        if(this.holeLine) return false;
        return this.isFeeder() ? this.isRingFull() : !this.ringCanBoard();
    }

    // còn đang chơi (chưa thắng, chưa hết lượt bấm / chưa sang store)
    canLose() {
        return !this.lose && !this.won && this.progress < 100 && this.count < this.clicksToStore;
    }

    failGame(delay: number = 500) {
        if(this.lose) return;
        AppLovinAnalytics.challengeFailed();
        this.checkTut();
        this.tutTween?.stop();
        this.lose = true;
        this.unschedule(this.checkBuses);
        this.offTouch();
        setTimeout(() => {
            ui.onLose();
        }, delay);
    }

    checkBuses() {
        // Ring3D: người lên xe ở lối ra của ring (checkRingExit, gọi trong updateRing) — ở đây chỉ xét thua
        if(this.isFeeder()) this.boardFeederRing();
        if(this.movingHumans.length == 0 && !this.slots.find(s => !s.bus)) {

            let buses = this.slots.map(s => s.bus).filter(b => b);
            let movingBus = buses.find(b => b.moving || b.packing);

            if(!movingBus && !this.lose && this.ringStuck() && !this.loseCheckTween) {

                console.log("Check lose");

                this.loseCheckTween = tween({})
                .delay(3)
                .call(() => {
                    this.loseCheckTween = null;

                    if(this.movingHumans.length == 0 && !this.slots.find(s => !s.bus)) {
                        let movingBus = buses.find(b => b.moving || b.packing);
                        if(!movingBus && !this.lose && this.ringStuck() && !this.loseCheckTween) {

                            this.failGame();

                        }
                    }
                })
                .start();
            }

        }
    }

    loseCheckTween: Tween<any> = null;

    getMovingHumanRoot(): Node {
        if(!this.movingHumanRoot?.isValid) {
            this.movingHumanRoot = new Node("MovingHumans");
            this.movingHumanRoot.parent = this.node;
            this.movingHumanRoot._objFlags = CCObject.Flags.DontSave;
        }
        // Giữ cùng hệ tọa độ/kích thước với node Human gốc, nhưng root này luôn active.
        this.movingHumanRoot.setPosition(this.human.position);
        this.movingHumanRoot.setRotation(this.human.rotation);
        this.movingHumanRoot.setScale(this.human.scale);
        this.movingHumanRoot.layer = this.human.layer;
        this.movingHumanRoot.active = true;
        return this.movingHumanRoot;
    }

    // fromRing: người vừa rời lối ra của ring -> đi qua các exitPoints (nếu có) rồi vào xe
    // exitPos: cuối ống ra riêng của slot (world, Line3DRing SnakeLoop) -> đi tới đó thay cho exitPoints
    moveHuman(human: Human, bus: Bus, fromRing: boolean = false, exitPos: Vec3 = null) {
        human.setMoving(true);
        // Ở ring mode, node Human gốc chỉ là template và đang inactive. Chuyển người từ
        // RingHumans sang node đó sẽ làm họ biến mất ngay khi bước ra khỏi ring. Dùng một root
        // active có cùng transform với Human để giữ nguyên cả world position lẫn kích thước.
        let movingParent = fromRing ? this.getMovingHumanRoot() : this.human;
        if(human.node.parent != movingParent) Ulis.addToParent(human.node, movingParent);
        human.node.eulerAngles = v3(0, 0, human.node.eulerAngles.z);
        // map xuống hố: chạy men theo mép đường ra xe, không xuyên qua các hàng khác
        if(fromRing && this.holeLine?.runToBus(human, bus)) return;
        let points: Vec3[] = [];
        if(fromRing && exitPos) {
            points.push(movingParent.inverseTransformPoint(v3(), exitPos));
        } else if(fromRing) {
            this.exitPoints.forEach(n => {
                if(n?.isValid) points.push(movingParent.inverseTransformPoint(v3(), n.worldPosition));
            });
        }
        if(!points.length) {
            let p0 = this.getBusHumanPos(bus.p0, bus, human);
            let lpos = human.node.getPosition();
            lpos.y = p0.y + bus.dis * 3.1;
            points.push(lpos);
        }
        Ulis.moveToPoints(human.node, points, () => {
            this.onLastPoint(human, bus);
        }, this.humanSpeed, true, null, 1, true);
    }

    onLastPoint(human: Human, bus: Bus) {
        let sl =  0.793/ this.human.scale.x;
        let p0 = this.getBusHumanPos(bus.p0, bus, human);
        let temp = v3(p0.x, human.node.position.y, p0.z);
        Ulis.moveTo(human.node, temp, () => {            
            let time = Ulis.moveTo(human.node, p0, () => {
                
                bus.addHuman(human);
                let index = bus.humans.length-1;
                // 1 xe giờ cần tới seatPoses.length * humanPerRow người (nhiều hơn số ghế vật lý)
                // nên lặp vòng qua đúng seatPoses.length điểm ghế thay vì index thẳng (tránh undefined).
                let seat = bus.seatPoses[index % bus.seatPoses.length];
                let p1 = seat.clone();
                p1.x = bus.dis;
                p1 = this.getBusHumanPos(p1, bus, human);
                let p2 = this.getBusHumanPos(seat, bus, human);
                p2 = Vec3.lerp(v3(), p1, p2, 0.01);
                Ulis.moveToPoints(human.node, [p1, p2], () => {
                    sm.playSoundDup(SoundType.Sit);
                    human.setMoving(false);
                    let eu = human.node.eulerAngles.clone();
                    setTimeout(() => {
                        human.node.eulerAngles = eu;
                        human.spin();
                    }, 0);
                    Ulis.addToParent(human.node, bus.node);
                    // Lên xe là biến mất luôn (scale về 0), không scale to lại để "ngồi" như
                    // trước nữa — vì giờ 1 xe cần tới seatPoses.length * humanPerRow người,
                    // nhiều hơn hẳn số ghế vật lý nên không đủ chỗ hiện hết mọi người.
                    tween(human.node)
                    .to(0.1, {scale: v3()}, {
                        easing: cEasing("backIn", 1)
                    })
                    .call(() => {
                        human.moving = false;
                        // đã thu về scale 0 nhưng vẫn bật thì vẫn vẽ (đủ tam giác), vẫn chạy animation tới lúc xe rời đi.
                        // Về cuối game nhiều slot cùng đón khách -> hàng trăm người "tàng hình" như vậy -> tụt fps.
                        // Tắt hẳn node (xe vẫn giữ trong bus.humans để đếm; xe rời đi thì bị huỷ cùng xe).
                        human.anim?.stop();
                        human.node.active = false;
                        this.movingHumans.splice(this.movingHumans.indexOf(human), 1);
                        bus.checkReady();
                        bus.pHumans.splice(bus.pHumans.indexOf(human), 1);
                        if(bus.pHumans.length == 0) {
                            bus.packing = false;
                        }
                    })
                    .start();
                }, this.humanSpeed, true, null, 1, true );
            }, this.humanSpeed, true, null, 1, true );
            
            let s = human.node.scale.clone();
            tween(human.node)
            .delay(time * 0.5)
            .to(time * 0.5, {scale: s.clone().multiplyScalar(sl)})
            .start();
        }, this.humanSpeed, true, null, 1, true );
    }

    getBusHumanPos(pos: Vec3, bus: Bus, human: Human) {
        let v = Ulis.getWpos(pos, bus.node);
        v = human.node.parent.inverseTransformPoint(v3(), v);
        return v;
    }

    moveBusOut(bus: Bus) {   
        bus.setSlot(null);
        let time = Ulis.moveTo(bus.node, bus.slotTurn, () => {}, this.busSpeed);    

        let angle = -90;
        let z = bus.node.eulerAngles.z;
        angle = nearestAngle(angle, z);
        
        tween(bus.node)
        .delay(time * 0.8)
        .to(time * 0.8, {eulerAngles: v3(0, 0, angle)})
        .call(() => {
            let pos = this.bound.des.getWorldPosition();
            Ulis.moveTo(bus.node, pos, () => {
                bus.onDespawn();
            }, this.busSpeed);

            // progress tính theo số lần bấm xe -> đạt 100% ngay khi bấm xe cuối, lúc đó các slot
            // khác vẫn có thể còn xe đang đón khách. Chỉ win khi mọi slot đã trống.
            if(!this.won && this.progress >= 100 && this.movingHumans.length == 0
                && this.slots.every(s => !s.bus || !s.bus.isValid)) {
                this.won = true;
                ui.onWin();
            }


        })
        .start();
    }


    getBFS(founded: Vec2[] = [], unchecked: Vec2[] = [], max: number, color: ColorType) {
        if(unchecked.length == 0) return;
        if(max <= 0) return;
        let o = unchecked.shift();
        let human = this.iHuman(o);
        let neighbors = this.getHumansAround(human)
        .filter((o, i) => o.color == color &&  i < max && !founded.some(f => f.x == o.index.x && f.y == o.index.y))
        .map(o => o.index); 
        neighbors.forEach(n => {
            let h = this.iHuman(n);            
            if(!h.cachedPath && human.cachedPath) {
                h.cachedPath = [human.index.clone() ,...human.cachedPath]
            }
        });
        founded.push(...neighbors);
        unchecked.push(...neighbors);
        this.getBFS(founded, unchecked, max - neighbors.length, color);
    }

    // editor: đổi height / radius / kéo Point... -> xếp lại người khi ngừng chỉnh 150ms (xếp mỗi frame rất lag).
    // Dùng setTimeout vì scene editor không tick update liên tục khi đứng yên.
    onRingRebuilt() {
        clearTimeout(this.ringRelayoutTimer);
        this.ringRelayoutTimer = setTimeout(() => {
            this.ringRelayoutTimer = 0;
            if(this.isValid && this.holePath && this.map?.isValid) {
                this.holePath.sample();
                this.updateRing(0);
                (globalThis as any).cce?.Engine?.repaintInEditMode?.();
                return;
            }
            if(!this.isValid || !this.line3DRing?.isValid) return;
            // vị trí ô tính theo tỉ lệ totalLength nên chỉ cần lấy lại lối ra rồi xếp lại theo đường mới
            this.ringExit = this.line3DRing.getExitRange();
            this.ringExits = this.line3DRing.getExits();
            if(this.snakeMode()) this.ringLoop = this.line3DRing.loopLength;
            this.updateRing(0);
            (globalThis as any).cce?.Engine?.repaintInEditMode?.();
        }, 150) as any;
    }

    update(deltaTime: number) {
        if(EDITOR_NOT_IN_PREVIEW) return;
        if(this.isFeeder()) this.updateRingSlots(deltaTime);
        else this.updateRing(deltaTime);
    }

    onDestroy() {
        clearTimeout(this.ringRelayoutTimer);
        this.offHolePath();
        if(this.line3DRing?.isValid) this.line3DRing.node.off(Line3DRing.REBUILT, this.onRingRebuilt, this);
    }
}


