import { _decorator, Animation, color, Component, Enum, MeshRenderer, Node, NodeSpace, Quat, RenderRoot2D, SkeletalAnimation, SkinnedMeshRenderer, Sprite, toRadian, tween, Tween, v2, v3, Vec2, Vec3 } from 'cc';
import { PoolMember } from '../Pool/PoolMember';
import { ColorType } from './Data';
import { gm } from './Game';
import { pm } from '../Pool/PoolManager';
import { Bus } from './Bus';
import { EDITOR_NOT_IN_PREVIEW } from 'cc/env';
import { AdjustSaturation } from '../Misc/Mats';
const { ccclass, property } = _decorator;
export enum Anim {
    Idle = 'Idle',
    Run = 'Run',
    Sit = 'Sit',
}
@ccclass('Human')
export class Human extends PoolMember {

    @property({type: Enum(ColorType)})
    set color(v: ColorType) {
        this._color = v;
        this.setColor(v);
    }
    get color() { return this._color; }
    _color: ColorType = ColorType.Red;
    @property
    index: Vec2 = v2();
    meshes: MeshRenderer[] = [];
    anim: SkeletalAnimation = null;
    cachedPath: Vec2[] = null;
    @property
    moving: boolean = false;
    sitting: boolean = false;
    bus: Bus = null;
    /** nhịp động tác chạy, chỉnh ở Game > Human Run Anim Speed */
    get runSpeed(): number { return gm?.humanRunAnimSpeed ?? 2; }
    sprite: Sprite = null!;
    shadow: MeshRenderer = null!;
    am: Animation = null!;
    @property
    lineIndex: number = 0;
    pTween: Tween<any> = tween({});
    rTween: Tween<any> = tween({});
    @property
    movingIndex: number = 0;
    row: any = null;


    init(color: ColorType, index: Vec2, lineIndex: number = 0) {
        this.color = color;
        this.index = index;
        this.lineIndex = lineIndex;
        this.movingIndex = lineIndex;
        this.cachedPath = null;
        this.moving = false;
        this.sitting = false;

        this.anim = this.getComponentInChildren(SkeletalAnimation);
        
        this.anim.clips.forEach((clip) => {
            if(!clip) return;
            // chỉ động tác chạy theo Inspector; đứng / ngồi giữ nhịp cũ
            clip.speed = clip.name == Anim.Run ? this.runSpeed : 2;
            // người lấy lại từ pool: state đã tạo sẵn, giữ speed cũ
            const st = this.anim.getState(clip.name);
            if(st) st.speed = clip.speed;
        });

        this.shadow = this.getComponentsInChildren(MeshRenderer).find(m => m.node.name == "Shadow");
        
        
        this.setColor(color);
        this.node.eulerAngles = v3(0, 0, -180);
        this.spin();

        this.shadow.node.active = false;
        this.anim.node.active = false;

        this.am = this.node.children[1].getComponentInChildren(Animation);
        this.set2D(false);
    }

    // Animation baked lấy tư thế từ texture đã bake sẵn, không đọc / ghi node xương (DeformationSystem, ~19 node / người).
    // Mỗi frame người di chuyển, engine vẫn phải đánh dấu lại cả cây xương -> với vài trăm người là vài ms CPU.
    // Chỉ bỏ khi chắc chắn không cần xương: đang baked và không có socket. Người cần anim real-time (HumanGroup makeLive) đừng gọi.
    bonesStripped: boolean = false;
    stripBones() {
        if(this.bonesStripped || !this.anim?.useBakedAnimation || this.anim.sockets?.length) return;
        const skin = this.anim.getComponentInChildren(SkinnedMeshRenderer);
        const bones = skin?.node.parent?.getChildByName("DeformationSystem");
        if(!bones) return;
        bones.destroy();
        this.bonesStripped = true;
    }

    // node chứa RenderRoot2D của sprite 2D (Misc/2D). Batcher2D duyệt mọi RenderRoot2D đang bật mỗi frame
    // dù bên trong không có gì hiện -> 448 người là vài ms/frame trên điện thoại, nên tắt cả cụm khi không dùng sprite 2D.
    root2D: Node = null;
    set2D(on: boolean) {
        if(!this.sprite) return;
        if(!this.root2D) {
            let n = this.sprite.node;
            while(n.parent && n.parent !== this.node && !n.getComponent(RenderRoot2D)) n = n.parent;
            this.root2D = n;
        }
        this.sprite.node.active = on;
        this.root2D.active = on;
        // anim "Human" (am) của sprite: state đã play vẫn chạy mỗi frame dù node tắt -> tạm dừng / chạy tiếp theo sprite
        if(!this.am) return;
        for(const clip of this.am.clips) {
            const st = clip ? this.am.getState(clip.name) : null;
            if(!st) continue;
            if(on) { if(st.isPaused) st.resume(); }
            else if(st.isPlaying && !st.isPaused) st.pause();
        }
    }
    
    setColor(cl: ColorType = this.color) {

        if(!this.sprite) {
            this.sprite = this.getComponentInChildren(Sprite);
        }
        if(cl !== ColorType.Black) {
            let c = gm.colors[cl].clone();
            let light = 0;
            let sat = 1.3;
            c.r += light;
            c.g += light;
            c.b += light; 
            let ad = AdjustSaturation(v3(c.r / 255, c.g / 255, c.b / 255), sat).multiplyScalar(255);
            c = color(ad.x, ad.y, ad.z, 255);
            this.sprite.color = c;
        } else {
            this.sprite.spriteFrame = gm.blackHuman;
        }

        if(this.meshes.length == 0) {
            this.meshes = this.getComponentsInChildren(MeshRenderer).filter(m => m.node.name == "Color")
        }
        // dùng setSharedMaterial: getter sharedMaterials trả về chính mảng nội bộ, sửa rồi gán lại
        // thì setter không thấy khác -> người trên ring đổi màu lần 2 vẫn giữ màu cũ
        this.meshes.forEach((mesh) => {
            mesh.setSharedMaterial(gm.humanMats[cl], mesh.sharedMaterials.length - 1);
        });
    }

    onDespawn() {
        pm.despawn(this);
    }
    
    setMoving(on: boolean) {
        this.moving = on;
        if(on) this.run();
        else this.idle();
    }

    run() {
        this.anim.node.active = true;
        // this.shadow.node.active = true;
        this.set2D(false);
        this.anim.play(Anim.Run);
    }

    idle() {
        this.anim.play(Anim.Idle);
    }

    // hiện model 3D, tắt sprite 2D (như run() nhưng không đổi animation)
    show3D() {
        this.anim.node.active = true;
        this.set2D(false);
    }

    sit() {
        this.anim.play(Anim.Sit);
    }

        
    // góc nghiêng model chỉ phụ thuộc hướng xoay (world) của node người -> nhớ lại để update() chỉ tính lại khi người xoay
    private spinRot = new Quat();
    private spinOk = false;
    spin(angle: number = -10) {
        this.node.children[0].setRotationFromEuler(-90, 180, 0);
        Quat.fromAxisAngle(Human.tmpQ, Vec3.UNIT_X, toRadian(angle));
        this.node.children[0].rotate(Human.tmpQ, NodeSpace.WORLD);
        Quat.copy(this.spinRot, this.node.worldRotation);
        // nghiêng khác mặc định (HumanGroup lean) thì update() sau vẫn tính lại như trước
        this.spinOk = angle === -10;
    }
    private static tmpQ = new Quat();

    onRing() {
        return this.row && this.row.slotIndex >= 0;
    }

    update(deltaTime: number) {
        if(this.moving || this.onRing()) {
            if(!this.spinOk || !Quat.equals(this.node.worldRotation, this.spinRot, 1e-6)) this.spin();
        }
    }
}


