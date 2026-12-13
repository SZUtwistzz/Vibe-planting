// =====================================================================
//  阳台双盆芽苗菜智能种植平台  (豌豆苗 + 萝卜苗)
//  Balcony twin-tray sprout platform — parametric layout model
//  OpenSCAD 2021+，无外部库。单位 mm。
//
//  坐标约定：
//    X = 架子宽度方向（左 → 右，左侧默认靠侧墙）
//    Y = 深度方向（Y=0 为正面/南侧/栏杆侧，Y=D 为背面/北墙）
//    Z = 高度（Z=0 为阳台地面）
//
//  标注说明：所有 “待测量” 的参数都是估计默认值，拿到实物后改这里即可。
// =====================================================================

/* ============ 0. 显示开关 ============ */
part           = "all";   // "all" 或某个零件名（导出单个零件用，见文末 part 名单）
show_shelf     = true;
show_trays     = true;
show_leak_tray = true;
show_tank      = true;
show_ebox      = true;
show_powerbank = true;
show_light     = true;
show_ov2640    = true;
show_action    = true;
show_tubing    = true;
show_cables    = true;
show_sensors   = true;
show_shade     = true;
show_walls     = true;   // 北墙 + 侧墙（半透明参考）
show_fov       = true;   // OV2640 / Action 视场线
shade_open     = false;  // true = 遮阳网卷起（中午以外）

/* ============ 1. 置物架（购买目标值） ============ */
W        = 450;   // 外形宽（含立杆） 目标 450，可接受 420–500
D        = 300;   // 外形深          目标 300，可接受 280–350
post_d   = 19;    // 立杆直径（常见 Ø16/19/25） 待测量
shelf_t  = 15;    // 层板厚度/护边高度（网片层板 ~15）待测量
// 三层层板底面高度（距地面）。层间净高 = 下一层底 - 本层顶
z_L1     = 60;    // 下层：水箱 + 泵
z_L2     = 360;   // 中层：两盘苗 + 灯
z_L3     = 760;   // 上层：电子盒 + 充电宝；OV2640 悬挂在上层板底
post_top_extra = 40;   // 立杆高出上层板面
wall_gap = 15;    // 架子与墙的间隙
wall_on_left = true;   // 侧墙在左（X<0）还是右

/* ============ 2. 育苗盒（2 套，待测量） ============ */
tray_L   = 180;   // 外长（沿 X） 待测量
tray_Wd  = 130;   // 外宽（沿 Y） 待测量
tray_H   = 50;    // 穴盘+底盘总高 待测量
tray_gap = 30;    // 两盘间隙 ≥30
tray_y   = 85;    // 盘前沿到架子正面距离（盘居中：(D - tray_Wd)/2）
cells_x  = 3;     // 6 孔 = 3 × 2
cells_y  = 2;
canopy_now = 30;  // 当前苗冠高出盘面（播种初期 ~0–30）
canopy_max = 150; // 收获前苗冠高度估计（豌豆苗 100–150）

/* 二级防漏大托盘（带边） */
leak_L = 420; leak_W = 260; leak_H = 30;  // 买现成的或用 PP 收纳盒盖替代

/* ============ 3. 水箱 + 泵 ============ */
tank_L = 250; tank_W = 180; tank_H = 140; // 4–5 L 带盖保鲜盒 默认估计
tank_x = 25;  tank_y = 90;                // 在下层的位置（靠左后，管路走左后立杆）
water_fill = 0.8;                          // 满水比例（示意）
pump_L = 37; pump_W = 38; pump_H = 28;     // USB 潜水泵 待测量
tube_od = 8; tube_id = 6;
tube_min_r = 5 * tube_od;                  // 最小弯曲半径估计 40
anti_siphon_arc_h = 60;                    // 水箱出口上方的向上弧

/* 供水方式："bottom" = 滴到接水底盘，椰糠从底部吸水（推荐，见文档冲突说明）
             "top"    = 滴头对准盘中心上方 */
water_mode = "bottom";
dripper_len = 33;                          // 012 滴头总长 待测量
dripper_above_tray = 25;                   // top 模式：滴头口离盘面高度

/* ============ 4. 电子盒 F22 ============ */
ebox_L = 160; ebox_W = 110; ebox_H = 90;   // 外形（L 沿 X）
ebox_wall = 3;                             // 壁厚 待测量
ebox_x = 190;                              // 盒左端 X（让 FPC 缝正好在相机上方）
ebox_riser = 40;                           // 盒下两根木条垫高，给底部 PG7 留空间
pg7_hole = 12.5;
pg7_count = 4;                             // 底部 PG7：电源、泵/灯、传感器、备用
fpc_slot_w = 26; fpc_slot_t = 3;           // FPC 窄缝（盒底）
fpc_max = 150;                             // FPC 总长上限

/* 充电宝 / 移动电源（UPS 用，需边充边放） */
pb_L = 140; pb_W = 70; pb_H = 25;          // 待测量
pb_x = 280; pb_y = 25;                     // 上层前右

/* ============ 5. 补光灯带 ============ */
light_len = 420;          // 每条长度（1 m 灯带剪两段）
light_w   = 12;           // 灯条 + 铝/亚克力背条宽
light_rows_y = [95, 135]; // 两条灯带 Y 位置（放在盘前半部，避开相机视线）
light_gap_to_canopy = 200;// 灯面离苗冠目标 150–250
light_tilt = 20;          // 灯面向后倾，补偿后半盘光照（度）

/* ============ 6. OV2640 摄像头 ============ */
cam_board = 25;           // 模组板边长 待测量
cam_drop  = 50;           // 镜头离上层板底面的下垂距离（软管支架短段）
cam_hfov_used = 80;       // 设计采用的水平视场（120° 镜头的有效可用范围取 80）
cam_vfov_used = 62;       // 对应 4:3 的垂直视场（估计）
cam_lens_fov_diag = 120;  // 镜头标称对角视场

/* ============ 7. Action 5 Pro 机位 ============ */
act_L = 70; act_W = 33; act_H = 45;         // 机身 待测量（含磁吸底座）
act_z_above_tray = 230;                       // 镜头比盘面高
act_offset = 60;                              // 从右前立杆向外伸出的距离（蟹钳夹+球头）

/* ============ 8. 传感器 ============ */
sht_plates = 4;  sht_plate_d = 120; sht_plate_gap = 22;  // 百叶罩：白塑料碟
sht_arm = 90;    // 百叶罩伸出右后立杆的距离
sht_z_above_L2 = 250;
bh_arm = 60;     // BH1750 伸出右侧的距离
probe_L = 98; probe_W = 23; probe_insert = 60;   // 电容土壤探头

/* ============ 9. 遮阳网 ============ */
shade_offset = 40;   // 网离架子正面
shade_pole_d = 20;   // PVC 管 Ø20

/* ============ 颜色 ============ */
C_SHELF  = [0.55,0.57,0.60];
C_TRAY   = [0.95,0.95,0.92];
C_LEAK   = [0.25,0.45,0.85,0.55];
C_COIR   = [0.45,0.30,0.18];
C_PLANT_PEA = [0.40,0.75,0.25];
C_PLANT_RAD = [0.55,0.80,0.35];
C_TANK   = [0.60,0.85,1.00,0.45];
C_WATER  = [0.20,0.50,0.95,0.55];
C_PUMP   = [0.15,0.15,0.15];
C_EBOX   = [0.92,0.92,0.88];
C_PB     = [0.20,0.20,0.25];
C_LIGHT  = [1.00,0.30,0.75];
C_CAM    = [0.10,0.10,0.10];
C_FPC    = [0.95,0.60,0.10];
C_ACTION = [0.30,0.30,0.30];
C_TUBE   = [0.70,0.90,1.00,0.8];
C_CABLE_P= [0.90,0.10,0.10];   // 5V 电源线
C_CABLE_S= [0.10,0.40,0.90];   // 信号线
C_SENS   = [0.85,0.15,0.15];
C_SHADE  = [1,1,1,0.35];
C_WALL   = [0.85,0.80,0.75,0.25];
C_FOV    = [1,0.9,0,0.35];

/* ============ 派生量（勿改） ============ */
L1_top = z_L1 + shelf_t;
L2_top = z_L2 + shelf_t;
L3_top = z_L3 + shelf_t;
H      = z_L3 + shelf_t + post_top_extra;    // 架子总高
tray_x0 = (W - (2*tray_L + tray_gap)) / 2;    // 左盘 X 起点
tray_xs = [tray_x0, tray_x0 + tray_L + tray_gap];
tray_top_z = L2_top + leak_H*0 + tray_H;      // 盘放在防漏托盘里（托盘底≈层板）
tray_cy = tray_y + tray_Wd/2;
trays_cx = W/2;
canopy_z_now = tray_top_z + canopy_now;
canopy_z_max = tray_top_z + canopy_max;
light_z = min(canopy_z_now + light_gap_to_canopy, z_L3 - 15);   // 灯面高度（上限：上层板底）

cam_x = ebox_x + 25;                         // 相机在 FPC 缝正下方
cam_y = D - 45;
cam_z = z_L3 - cam_drop;                     // 镜头高度
cam_h_above_tray = cam_z - tray_top_z;
cam_aim = [trays_cx, tray_cy, tray_top_z];   // 对准两盘中心
cam_tilt_down = atan2(cam_z - tray_top_z, cam_y - tray_cy);  // 光轴与水平夹角
cam_dist = norm([cam_x - cam_aim[0], cam_y - cam_aim[1], cam_z - cam_aim[2]]);
cam_cover_w = 2 * cam_dist * tan(cam_hfov_used/2);
trays_total_w = 2*tray_L + tray_gap;
fpc_len_est = (ebox_wall + 15) + ebox_riser + shelf_t + cam_drop + 10;  // 盒内+垫高+板厚+下垂+余量

// 视线遮挡检查：相机到盘面最远前沿的视线，在每条灯带 Y 处的高度
function sight_z_at(y) = tray_top_z + (cam_z - tray_top_z) * (y - tray_y) / (cam_y - tray_y);

act_pos = [W + act_offset*0.7, -act_offset*0.7, tray_top_z + act_z_above_tray];

/* ============ 计算结果输出（F5 后看 Console） ============ */
echo(str("架子外形 W×D×H = ", W, " × ", D, " × ", H, " mm"));
echo(str("层间净高: L1→L2 = ", z_L2 - L1_top, " mm, L2→L3 = ", z_L3 - L2_top, " mm"));
echo(str("盘面高度 = ", tray_top_z, " mm; 苗冠(现/最大) = ", canopy_z_now, " / ", canopy_z_max));
echo(str("灯面高度 = ", light_z, " mm; 灯面-苗冠(现) = ", light_z - canopy_z_now,
         " mm; 灯面-苗冠(最大, 灯升到顶) = ", (z_L3 - 15) - canopy_z_max, " mm"));
echo(str("OV2640 镜头高度(地面) = ", cam_z, " mm; 离盘面 = ", cam_h_above_tray, " mm (要求 200–300)"));
echo(str("OV2640 俯角(光轴与水平) = ", cam_tilt_down, "°; 到盘中心距离 = ", cam_dist, " mm"));
echo(str("OV2640 盘面处水平覆盖宽度 @", cam_hfov_used, "° = ", cam_cover_w,
         " mm; 两盘总宽 = ", trays_total_w, " → ", cam_cover_w >= trays_total_w ? "一个镜头可看两盘 ✓" : "覆盖不足 ✗"));
for (y = light_rows_y)
  echo(str("灯带 y=", y, ": 视线高度 = ", sight_z_at(y), " mm, 灯面 = ", light_z,
           (light_z > sight_z_at(y) + light_w) ? " → 不挡盘面 ✓" : " → 挡视线 ✗"));
echo(str("FPC 估计长度 = ", fpc_len_est, " mm (上限 ", fpc_max, ")",
         fpc_len_est <= fpc_max ? " ✓" : " ✗"));
echo(str("电子盒底 - 水箱液面 = ", (L3_top + ebox_riser) - (L1_top + tank_H*water_fill), " mm (要求 ≥150)"));
echo(str("盘底 - 水箱液面 = ", L2_top - (L1_top + tank_H*water_fill), " mm (>0 防虹吸)"));

/* ============ 工具 ============ */
function want(name, flag) = flag && (part == "all" || part == name);

module rod(p1, p2, d) {        // 两点间圆柱（管路/线缆）
  v = p2 - p1; L = norm(v);
  if (L > 0.01)
    translate(p1)
      rotate([0, acos(v[2]/L), atan2(v[1], v[0])])
        cylinder(d = d, h = L, $fn = 12);
}
module polyline(pts, d) {
  for (i = [0 : len(pts) - 2]) {
    rod(pts[i], pts[i+1], d);
    translate(pts[i+1]) sphere(d = d, $fn = 12);
  }
}

/* ============ 置物架 ============ */
module shelf() {
  color(C_SHELF) {
    for (x = [post_d/2, W - post_d/2], y = [post_d/2, D - post_d/2])
      translate([x, y, 0]) cylinder(d = post_d, h = H, $fn = 24);
    for (z = [z_L1, z_L2, z_L3]) shelf_board(z);
  }
}
module shelf_board(z) {   // 网片层板：外框 + 网格 + 护边
  translate([0, 0, z]) difference() {
    cube([W, D, shelf_t]);
    translate([12, 12, -1]) cube([W - 24, D - 24, shelf_t + 2]);
  }
  for (x = [12 : 25 : W - 12]) translate([x, 6, z + 2]) cube([3, D - 12, 3]);
  for (y = [12 : 50 : D - 12]) translate([6, y, z + 2]) cube([W - 12, 3, 3]);
}

/* ============ 苗盘 ============ */
module tray(x, plant_col, label) {
  translate([x, tray_y, L2_top]) {
    color(C_TRAY) difference() {           // 底盘 + 穴盘外形
      cube([tray_L, tray_Wd, tray_H]);
      translate([3, 3, 6]) cube([tray_L - 6, tray_Wd - 6, tray_H]);
    }
    cl = (tray_L - 6) / cells_x; cw = (tray_Wd - 6) / cells_y;
    for (i = [0 : cells_x - 1], j = [0 : cells_y - 1])
      translate([3 + i*cl + 2, 3 + j*cw + 2, 8]) {
        color(C_COIR) cube([cl - 4, cw - 4, tray_H - 14]);
        color(plant_col) translate([0, 0, tray_H - 14]) cube([cl - 4, cw - 4, canopy_now + 6]);
      }
  }
}
module trays() {
  tray(tray_xs[0], C_PLANT_PEA, "豌豆苗");
  tray(tray_xs[1], C_PLANT_RAD, "萝卜苗");
}
module leak_tray() {
  color(C_LEAK) translate([(W - leak_L)/2, (D - leak_W)/2, L2_top - 2]) difference() {
    cube([leak_L, leak_W, leak_H]);
    translate([3, 3, 3]) cube([leak_L - 6, leak_W - 6, leak_H]);
  }
}

/* ============ 水箱 + 泵 ============ */
module tank() {
  translate([tank_x, tank_y, L1_top]) {
    color(C_TANK) difference() {
      cube([tank_L, tank_W, tank_H]);
      translate([2, 2, 2]) cube([tank_L - 4, tank_W - 4, tank_H]);
    }
    color(C_TANK) translate([0, 0, tank_H]) cube([tank_L, tank_W, 4]);      // 盖
    color(C_WATER) translate([3, 3, 3]) cube([tank_L - 6, tank_W - 6, tank_H*water_fill - 3]);
    color(C_PUMP) translate([20, tank_W - pump_W - 20, 2]) cube([pump_L, pump_W, pump_H]);
  }
}

/* ============ 电子盒 + 充电宝 ============ */
ebox_y = D - ebox_W - 10;
module ebox() {
  // 垫高木条 ×2
  color([0.75,0.6,0.4]) for (dx = [10, ebox_L - 30])
    translate([ebox_x + dx, ebox_y, L3_top]) cube([20, ebox_W, ebox_riser]);
  translate([ebox_x, ebox_y, L3_top + ebox_riser]) {
    color(C_EBOX) difference() {
      cube([ebox_L, ebox_W, ebox_H]);
      // 底部 PG7 孔
      for (i = [0 : pg7_count - 1])
        translate([45 + i*30, ebox_W/2, -1]) cylinder(d = pg7_hole, h = 10, $fn = 24);
      // FPC 窄缝（底部，靠左）
      translate([25 - fpc_slot_w/2, ebox_W - 25 - fpc_slot_t/2, -1]) cube([fpc_slot_w, fpc_slot_t, 10]);
    }
    color([0.3,0.3,0.3]) for (i = [0 : pg7_count - 1])      // PG7 格兰头
      translate([45 + i*30, ebox_W/2, -18]) cylinder(d = 15, h = 18, $fn = 6);
  }
}
module powerbank() {
  color(C_PB) translate([pb_x, pb_y, L3_top + 10]) cube([pb_L, pb_W, pb_H]);
  color([0.75,0.6,0.4]) translate([pb_x + 10, pb_y, L3_top]) cube([pb_L - 20, pb_W, 10]); // 散热垫条
}

/* ============ 补光灯 ============ */
module grow_light() {
  for (y = light_rows_y) {
    translate([(W - light_len)/2, y, light_z]) rotate([-light_tilt, 0, 0]) {
      color([0.8,0.8,0.8]) translate([0, -light_w/2, 0]) cube([light_len, light_w, 3]);   // 铝/亚克力背条
      color(C_LIGHT) translate([0, -4, -2]) cube([light_len, 8, 2]);                         // 灯带
    }
    // 魔术贴吊带（从上层板底吊下，可调高度）
    color([0.1,0.1,0.1]) for (x = [(W - light_len)/2 + 20, (W + light_len)/2 - 20])
      translate([x - 10, y - 1, light_z + 3]) cube([20, 2, z_L3 - light_z - 3]);
  }
}

/* ============ OV2640 ============ */
module ov2640() {
  translate([cam_x, cam_y, cam_z]) {
    // 短软管支架：从上层板底到相机
    color([0.2,0.2,0.2]) cylinder(d = 8, h = cam_drop, $fn = 12);
    // 模组板（朝向盘中心）
    rotate([0, 0, atan2(cam_aim[1] - cam_y, cam_aim[0] - cam_x)])
      rotate([0, 90 + cam_tilt_down, 0]) {
        color(C_CAM) translate([-cam_board/2, -cam_board/2, -3]) cube([cam_board, cam_board, 3]);
        color(C_CAM) cylinder(d = 14, h = 15, $fn = 24);      // 镜头
        color([0.3,0.3,0.3]) translate([0,0,15]) cylinder(d1 = 18, d2 = 24, h = 10, $fn = 24); // 遮雨罩（瓶盖改）
      }
  }
  // FPC
  color(C_FPC) translate([cam_x - 10, cam_y - 1, cam_z])
    cube([20, 1, L3_top + ebox_riser + 15 - cam_z]);
}
module ov_fov() {
  // 视场四角射线（以 cam_hfov_used × cam_vfov_used 投到盘面）
  ax = cam_aim; c = [cam_x, cam_y, cam_z];
  hw = trays_total_w/2 + 10;
  for (p = [[ax[0]-hw, tray_y, ax[2]], [ax[0]+hw, tray_y, ax[2]],
            [ax[0]-hw, tray_y+tray_Wd, ax[2]], [ax[0]+hw, tray_y+tray_Wd, ax[2]]])
    color(C_FOV) rod(c, p, 2);
}

/* ============ Action 5 Pro ============ */
module action_cam() {
  aim = [trays_cx, tray_cy, tray_top_z + 40];
  // 蟹钳夹在右前立杆上
  color([0.1,0.1,0.1]) translate([W - post_d/2 - 15, post_d/2 - 15, act_pos[2] - 40]) cube([30, 30, 50]);
  color([0.4,0.4,0.4]) rod([W - post_d/2, post_d/2, act_pos[2] - 15], act_pos, 10);  // 1/4" 球头杆
  translate(act_pos)
    rotate([0, 0, atan2(aim[1] - act_pos[1], aim[0] - act_pos[0])])
      rotate([0, atan2(act_pos[2] - aim[2], norm([aim[0]-act_pos[0], aim[1]-act_pos[1]])), 0]) {
        color(C_ACTION) translate([-act_W/2, -act_L/2, -act_H/2]) cube([act_W, act_L, act_H]);
        color([0.05,0.05,0.05]) translate([act_W/2, 0, 0]) rotate([0, 90, 0]) cylinder(d = 22, h = 8, $fn = 24);
      }
  if (show_fov && (part == "all" || part == "fov"))
    for (p = [[tray_x0, tray_y, tray_top_z], [tray_x0, tray_y + tray_Wd, tray_top_z]])
      color([1,0.5,0,0.35]) rod(act_pos, p, 2);
}

/* ============ 管路 ============ */
module tubing() {
  ox = tank_x + 40; oy = tank_y + tank_W - 30; oz = L1_top + tank_H + 4;  // 盖上出管孔
  up = post_d + 12;                       // 沿左后立杆内侧
  route_z = tray_top_z + 40;              // 横向主管高度（盘沿以上）
  back_y = D - 25;
  tee = [trays_cx, back_y, route_z];
  pts_main = [
    [ox, oy, L1_top + tank_H*0.5],        // 泵出口（简化）
    [ox, oy, oz + anti_siphon_arc_h],      // 向上弧顶
    [up, back_y - 10, oz + anti_siphon_arc_h],
    [up, back_y, route_z - 40],
    [up, back_y, route_z],
    tee
  ];
  color(C_TUBE) polyline(pts_main, tube_od);
  color([1,1,1]) translate(tee) cube([18, 12, 12], center = true);         // T 三通
  for (k = [0, 1]) {
    tcx = tray_xs[k] + tray_L/2;
    end = (water_mode == "top")
          ? [tcx, tray_cy, tray_top_z + dripper_above_tray + dripper_len]
          : [tcx, tray_y + tray_Wd - 8, tray_top_z + 15 + dripper_len];
    br = [[tee[0], tee[1], tee[2]], [tcx, back_y, route_z], [tcx, end[1], route_z], end];
    color(C_TUBE) polyline(br, tube_od);
    color([0.2,0.6,0.2]) translate(end - [0, 0, dripper_len]) cylinder(d1 = 4, d2 = 10, h = dripper_len, $fn = 16);
  }
  // 扎带固定点（约每 150–200 mm）
  color([0.1,0.1,0.1]) for (z = [L1_top + 200 : 170 : route_z])
    translate([up, back_y, z]) cube([14, 14, 3], center = true);
}

/* ============ 线缆 ============ */
module cables() {
  rx = W - post_d/2 - 14;  ry = D - post_d/2 - 14;      // 右后立杆内侧：电源线
  sx = W - post_d/2 - 4;   sy = D - post_d/2 - 24;      // 信号线另走一侧
  ebz = L3_top + ebox_riser;
  // 5V 电源：充电宝 → 电子盒（带滴水环）
  color(C_CABLE_P) polyline([[pb_x + pb_L, pb_y + pb_W/2, L3_top + 22],
                             [W - 30, pb_y + pb_W/2, L3_top + 5],
                             [W - 30, ebox_y - 10, L3_top - 25],      // 滴水环最低点
                             [ebox_x + 135, ebox_y + ebox_W/2, L3_top - 25],
                             [ebox_x + 135, ebox_y + ebox_W/2, ebz - 18]], 4);
  // 5V 到泵：盒 → 右后立杆 → 下层 → 水箱
  color(C_CABLE_P) polyline([[ebox_x + 105, ebox_y + ebox_W/2, ebz - 18],
                             [ebox_x + 105, ebox_y + ebox_W/2, L3_top - 40],
                             [rx, ry, L3_top - 60],
                             [rx, ry, L1_top + tank_H + 50],                       // 沿立杆下到水箱盖上方
                             [tank_x + tank_L - 30, ry, L1_top + tank_H + 50],
                             [tank_x + tank_L - 30, tank_y + tank_W - 40, L1_top + tank_H + 50],
                             [tank_x + tank_L - 30, tank_y + tank_W - 40, L1_top + tank_H + 4]], 4);  // 从盖孔垂直进入
  // 5V 到灯带
  color(C_CABLE_P) polyline([[rx, ry, light_z + 40], [W - 20, light_rows_y[1], light_z + 40],
                             [(W + light_len)/2, light_rows_y[1], light_z]], 3);
  // 信号线：盒 → 右侧 → 土壤探头 / SHT31 / BH1750
  color(C_CABLE_S) polyline([[ebox_x + 75, ebox_y + ebox_W/2, ebz - 18],
                             [ebox_x + 75, ebox_y + ebox_W/2, L3_top - 40],
                             [sx, sy, L3_top - 60],
                             [sx, sy, tray_top_z + 10]], 4);
  for (k = [0, 1]) {
    px = tray_xs[k] + tray_L/2;
    color(C_CABLE_S) polyline([[sx, sy, tray_top_z + 10],
                               [px + (k == 0 ? 0 : 0), tray_y - 12, tray_top_z + 12],
                               [px, tray_y + 30, tray_top_z + probe_L - probe_insert]], 3);
  }
  // Action 供电（充电宝 → 右前立杆 → Action）
  color(C_CABLE_P) polyline([[pb_x + pb_L - 10, pb_y, L3_top + 12],
                             [W - post_d/2 - 4, post_d/2 + 4, L3_top - 30],
                             [W - post_d/2 - 4, post_d/2 + 4, act_pos[2] - 60],
                             act_pos - [0, 0, 20]], 3);
}

/* ============ 传感器 ============ */
module sensors() {
  // 土壤探头：插在前排中格（滴水点在后侧/中心，不重叠）
  for (k = [0, 1]) {
    px = tray_xs[k] + tray_L/2;
    color(C_SENS) translate([px - probe_W/2, tray_y + 30 - 1, tray_top_z - probe_insert])
      cube([probe_W, 2, probe_L]);
  }
  // SHT31 百叶罩：右后立杆外伸
  shx = W + sht_arm; shy = D - 40; shz = L2_top + sht_z_above_L2;
  color([0.6,0.6,0.6]) rod([W, shy, shz], [shx, shy, shz], 8);                  // 伸臂（铝/木条）
  for (i = [0 : sht_plates - 1])
    color([1,1,1]) translate([shx, shy, shz - i*sht_plate_gap])
      cylinder(d1 = sht_plate_d, d2 = sht_plate_d - 30, h = 6, $fn = 36);
  color([0.5,0.5,0.5]) for (a = [0, 120, 240])
    translate([shx + 40*cos(a), shy + 40*sin(a), shz - sht_plates*sht_plate_gap]) cylinder(d = 4, h = sht_plates*sht_plate_gap + 8, $fn = 8);
  color(C_SENS) translate([shx - 7, shy - 6, shz - 2*sht_plate_gap + 5]) cube([13, 11, 2]);
  // BH1750：右侧伸出，朝上，比当前苗冠高 20（随苗长高沿立杆上移）
  bhz = canopy_z_now + 20;
  color([0.6,0.6,0.6]) rod([W, tray_cy, bhz], [W + bh_arm, tray_cy, bhz], 6);
  color([0.1,0.3,0.8]) translate([W + bh_arm - 10, tray_cy - 7, bhz]) cube([19, 14, 2]);
}

/* ============ 遮阳网（南侧卷帘） ============ */
module shade() {
  y = -shade_offset;
  top = L3_top + 20;
  bot = shade_open ? top - 40 : L2_top - 20;
  color([0.9,0.9,0.9]) for (x = [-10, W + 10])            // PVC 竖杆扎在前立杆上
    translate([x, y, L2_top - 40]) cylinder(d = shade_pole_d, h = top - L2_top + 80, $fn = 16);
  color([0.9,0.9,0.9]) translate([-10, y, top]) rotate([0, 90, 0]) cylinder(d = shade_pole_d, h = W + 20, $fn = 16);
  color(C_SHADE) translate([-10, y - 1, bot]) cube([W + 20, 1, top - bot]);
  // 顶部遮檐（盖住灯和上层前半）
  color(C_SHADE) translate([-10, y, top]) cube([W + 20, D * 0.55, 1]);
}

/* ============ 墙 ============ */
module walls() {
  color(C_WALL) translate([-200, D + wall_gap, 0]) cube([W + 400, 10, H + 200]);
  wx = wall_on_left ? -wall_gap - 10 : W + wall_gap;
  color(C_WALL) translate([wx, -200, 0]) cube([10, D + wall_gap + 200, H + 200]);
}

/* ============ 装配 ============ */
if (want("shelf", show_shelf))           shelf();
if (want("trays", show_trays))           trays();
if (want("leak_tray", show_leak_tray))   leak_tray();
if (want("tank", show_tank))             tank();
if (want("ebox", show_ebox))             ebox();
if (want("powerbank", show_powerbank))   powerbank();
if (want("light", show_light))           grow_light();
if (want("ov2640", show_ov2640))         ov2640();
if (want("action", show_action))         action_cam();
if (want("tubing", show_tubing))         tubing();
if (want("cables", show_cables))         cables();
if (want("sensors", show_sensors))       sensors();
if (want("shade", show_shade))           shade();
if (want("walls", show_walls))           walls();
if (want("fov", show_fov))               ov_fov();
// part 名单：shelf trays leak_tray tank ebox powerbank light ov2640 action tubing cables sensors shade walls fov
