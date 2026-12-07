// Blade Element Theory flight-physics kernel compiled to wasm32-unknown-unknown.
// Exact numerical port of src/bet-airfoils.js evalAirfoil360 and the hot evaluate()
// integration loop of src/bet-engine.js (propeller BEMT + blade elements + fuselage).
// Operates on flat f64 regions inside linear memory: zero allocations per evaluate().

use std::f64::consts::PI;

mod tables;
mod crash;

pub use crash::{crash_split_plane, crash_step_debris, crash_version};
use tables::AIRFOILS;

const D2R: f64 = PI / 180.0;

#[inline(always)]
fn clamp(v: f64, a: f64, b: f64) -> f64 {
    if v < a {
        a
    } else if v > b {
        b
    } else {
        v
    }
}

#[inline(always)]
fn smooth(a: f64, b: f64, x: f64) -> f64 {
    let t = clamp((x - a) / (b - a), 0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline(always)]
fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

#[inline(always)]
fn air_viscosity(t_in: f64) -> f64 {
    let t = f64::max(150.0, t_in);
    1.458e-6 * (t * t.sqrt()) / (t + 110.4)
}

// Residual Helmbold-vs-Prandtl lift-slope factor (see bet-engine.js).
#[inline(always)]
fn residual_finite_factor(ar: f64, e: f64, cos_sweep: f64, m: f64) -> f64 {
    if m > 1.25 {
        return clamp(1.0 - 0.14 / f64::max(0.8, ar), 0.78, 0.98);
    }
    let a0 = 2.0 * PI;
    let prandtl = 1.0 / (1.0 + a0 / (PI * f64::max(1.0, ar) * f64::max(0.5, e)));
    let beta2 = f64::max(0.18, 1.0 - f64::min(m, 0.86) * f64::min(m, 0.86) * cos_sweep * cos_sweep);
    let tan2 = (1.0 - cos_sweep * cos_sweep) / f64::max(0.10, cos_sweep * cos_sweep);
    let helmbold = ar / (2.0 + (4.0 + ar * ar * (1.0 + tan2 / beta2)).sqrt());
    clamp(helmbold / f64::max(0.15, prandtl), 0.62, 1.04)
}

#[derive(Clone, Copy, Default)]
struct AfResult {
    cl: f64,
    cd: f64,
    cm: f64,
    stall: f64,
    ac_shift: f64,
}

// 360-degree airfoil polar: exact port of evalAirfoil360 in bet-airfoils.js.
#[inline(always)]
fn eval_airfoil(
    foil: &tables::Airfoil,
    alpha_in: f64,
    re: f64,
    mach_normal: f64,
    mach_free: f64,
    d_alpha0: f64,
    d_alpha_stall: f64,
    d_cl_max: f64,
    d_cd_surf: f64,
    d_cm_surf: f64,
    spoiler: f64,
    vortex_k: f64,
    out: &mut AfResult,
) {
    let mut a = alpha_in;
    if a > PI || a < -PI {
        a = ((a + PI) % (2.0 * PI) + 2.0 * PI) % (2.0 * PI) - PI;
    }

    let re_t = clamp(
        (f64::ln(f64::max(1e4, re)) - foil.log_re_low) * foil.inv_log_re_span,
        0.0,
        1.0,
    );
    let lo = &foil.low;
    let hi = &foil.high;
    let mut cl_alpha = lerp(lo.cl_alpha, hi.cl_alpha, re_t);
    let alpha0 = lerp(lo.alpha0, hi.alpha0, re_t) - d_alpha0;
    let a_pos = lerp(lo.a_pos, hi.a_pos, re_t) + d_alpha_stall - 0.18 * f64::max(0.0, d_alpha0);
    let a_neg = lerp(lo.a_neg, hi.a_neg, re_t) - 0.35 * d_alpha_stall - 0.55 * f64::max(0.0, d_alpha0);
    let cl_drop = lerp(lo.cl_max_drop, hi.cl_max_drop, re_t);
    let cd_min = lerp(lo.cd_min, hi.cd_min, re_t);
    let cl_min_drag = lerp(lo.cl_min_drag, hi.cl_min_drag, re_t);
    let k_bucket = lerp(lo.k_bucket, hi.k_bucket, re_t);
    let cm0 = lerp(lo.cm0, hi.cm0, re_t);
    let stall_sharp = lerp(lo.stall_sharp, hi.stall_sharp, re_t);

    let mn = f64::max(0.0, mach_normal);
    let m = f64::max(0.0, mach_free);
    let mut pg_scale = 1.0;
    let mut cd_wave = 0.0;

    if mn < 0.86 {
        let m_clamped = f64::min(mn, 0.82);
        pg_scale = 1.0 / (1.0 - m_clamped * m_clamped).sqrt();
    } else if mn < 1.20 {
        let t = smooth(0.86, 1.20, mn);
        let peak = 1.75;
        let sup = 4.0 / (1.20f64 * 1.20 - 1.0).sqrt();
        pg_scale = lerp(peak, sup / f64::max(cl_alpha, 4.5), t);
    } else {
        let beta_sup = (mn * mn - 1.0).sqrt();
        let ack_slope = 4.0 / f64::max(0.55, beta_sup);
        pg_scale = ack_slope / f64::max(cl_alpha, 4.5);
    }
    pg_scale = clamp(pg_scale, 0.16, 1.80);
    cl_alpha *= pg_scale;

    let mdd_eff = f64::max(0.55, foil.mdd - 0.10 * a.abs());
    if mn > mdd_eff {
        if mn < 1.15 {
            let dm = mn - mdd_eff;
            cd_wave = 18.0 * foil.tc * dm * dm * dm / f64::max(0.03, 1.0 - mdd_eff);
            let cd_wave_cap = f64::max(0.008, (5.333 * foil.tc * foil.tc) / (1.15f64 * 1.15 - 1.0).sqrt());
            cd_wave = f64::min(cd_wave, cd_wave_cap);
        } else {
            let beta_sup = f64::max(0.2, mn * mn - 1.0).sqrt();
            cd_wave = (3.4 * foil.tc * foil.tc) / beta_sup;
        }
    }

    let ac_shift = f64::min(0.25, 0.08 * smooth(0.86, 1.18, m) + 0.17 * smooth(0.84, 1.32, mn));

    let (sin_a, cos_a) = a.sin_cos();
    let abs_a = a.abs();

    let cl_post = 1.08 * (2.0 * a).sin();
    let cd_post = cd_min + 1.98 * sin_a * sin_a;
    // Math.sign(cosA || 1): JS treats 0/-0 as falsy -> sign 1.
    let cos_sign = if cos_a == 0.0 { 1.0 } else if cos_a > 0.0 { 1.0 } else { -1.0 };
    let cm_post = -0.23 * sin_a * sin_a.abs() * cos_sign;

    let mut stall = 0.0;
    let stall_band = 0.095 / stall_sharp;
    if a > a_pos {
        stall = smooth(a_pos, a_pos + stall_band, a);
    } else if a < a_neg {
        stall = smooth(a_neg, a_neg - stall_band, a);
    }
    if abs_a > 1.3 {
        stall = 1.0;
    }

    let a_eff = a - alpha0;
    let mut cl_att = cl_alpha * a_eff;

    let cl_max_pos = cl_alpha * (a_pos - alpha0) * 0.92 + d_cl_max;
    let cl_max_neg = cl_alpha * (a_neg - alpha0) * 0.92;
    if a > a_pos - 0.06 && a < a_pos + stall_band {
        let knee = smooth(a_pos - 0.06, a_pos + 0.015, a);
        cl_att = lerp(cl_att, cl_max_pos, knee * 0.42);
    } else if a < a_neg + 0.06 && a > a_neg - stall_band {
        let knee = smooth(a_neg + 0.06, a_neg - 0.015, a);
        cl_att = lerp(cl_att, cl_max_neg, knee * 0.42);
    }

    if vortex_k > 0.0 && abs_a < 0.75 {
        let vortex_fade = (1.0 - smooth(0.45, 0.72, abs_a)) * (1.0 - 0.8 * smooth(1.0, 2.8, m));
        cl_att += vortex_k * sin_a * sin_a.abs() * cos_a * vortex_fade;
    }

    // Math.sign(a || 1)
    let a_sign = if a == 0.0 { 1.0 } else if a > 0.0 { 1.0 } else { -1.0 };
    let post_drop = stall * (1.0 - smooth(0.35, 0.78, abs_a)) * cl_drop * a_sign;
    let mut cl = lerp(cl_att, cl_post, stall) - post_drop * (1.0 - 0.5 * stall);

    let d_cl_b = cl_att - cl_min_drag;
    let cd_att = cd_min + k_bucket * d_cl_b * d_cl_b + cd_wave + d_cd_surf;
    let s2 = stall * stall * (3.0 - 2.0 * stall);
    let mut cd = lerp(cd_att, cd_post + d_cd_surf * 0.5, s2);
    if mn > 1.15 && foil.delta_vortex != 0.0 {
        cd += (cl * cl) * 0.012 * (1.0 - stall);
    }

    let cm_att = cm0 * pg_scale + d_cm_surf * f64::min(1.15, pg_scale);
    let mut cm = lerp(cm_att, cm_post, stall);

    if spoiler > 1e-4 {
        let sp = clamp(spoiler, 0.0, 1.0);
        cl *= 1.0 - 0.74 * sp;
        cl -= 0.34 * sp * (1.0 - stall);
        cd += 0.22 * sp;
        cm += 0.04 * sp;
    }

    out.cl = cl;
    out.cd = cd;
    out.cm = cm;
    out.stall = stall;
    out.ac_shift = ac_shift;
}

// ---------------------------------------------------------------------------
// Flat-memory model layout. All offsets are f64-slot units relative to modelPtr.
// src/bet-wasm.js writes this layout and must stay in sync with these constants.
// ---------------------------------------------------------------------------

const HDR_NELEM: usize = 0;
const HDR_NSURF: usize = 1;
const HDR_NPROP: usize = 2;
const HDR_OFF_STATE: usize = 4;
const HDR_OFF_STATIONS: usize = 5;
const HDR_OFF_OUTPUT: usize = 6;
const HDR_OFF_ELEMTEL: usize = 7;
const HDR_OFF_INPUT: usize = 8;
const HDR_REFS: usize = 9; // refS refB refC wingArea wingMeanX wingMeanY wingAR dxTail (8)
const HDR_FUS: usize = 17; // length frontArea sideArea planArea wetArea cd0 cdWaveK cdWaveM0 cdCross munkPitch munkYaw gearCd gearY gearX (14)
const HDR_PROP_OFF: usize = 31;
const HDR_ELEM_OFF: usize = 32;
const HDR_CTRL_OFF: usize = 33;
const HDR_SURF_OFF: usize = 34;
const HDR_PROPS: usize = 35; // nProp x PROP_HDR

const PROP_HDR: usize = 17;
const P_HX: usize = 0; // hx hy hz (0..2)
const P_R: usize = 3;
const P_RHUB: usize = 4;
const P_DISK_AREA: usize = 5;
const P_NBLADES: usize = 6;
const P_DIR: usize = 7;
const P_INERTIA: usize = 8;
const P_CONST_SPEED: usize = 9;
const P_BETA_MIN: usize = 10;
const P_BETA_MAX: usize = 11;
const P_BETA_FIXED: usize = 12;
const P_SWIRL_GAIN: usize = 13;
const P_FOIL_ID: usize = 14;
const P_NAZ: usize = 15;
const P_NRAD: usize = 16;

const ELEM_STRIDE: usize = 28;
const E_PX: usize = 0; // px py pz (0..2)
const E_UX: usize = 3; // ux uy uz (3..5)
const E_NX: usize = 6; // nx ny nz (6..8)
const E_SX: usize = 9; // sx sy sz (9..11)
const E_CHORD: usize = 12;
const E_AREA: usize = 14;
const E_ETA: usize = 15;
const E_COS_SWEEP: usize = 16;
const E_TIP_LOSS: usize = 17;
const E_AR_EFF: usize = 18;
const E_OSWALD: usize = 19;
const E_VORTEX_K: usize = 20;
const E_DW_RECEIVES: usize = 21;
const E_TTAIL: usize = 22;
const E_FOIL_ID: usize = 23;
const E_ROLE: usize = 24;
const E_SIDE: usize = 25;
const E_CTRL_OFF: usize = 26;
const E_CTRL_CNT: usize = 27;

const CTRL_STRIDE: usize = 12;
const C_TYPE: usize = 0;
const C_COV: usize = 1;
const C_TAU: usize = 2;
const C_GAIN: usize = 3;
const C_SIGN: usize = 4;
const C_ROLL_GAIN: usize = 5;
const C_YAW_GAIN: usize = 6;
const C_DCL_MAX: usize = 7;
const C_DCD: usize = 8;
const C_DCM: usize = 9;
const C_DALPHA_STALL: usize = 10;
const C_MAX_RAD: usize = 11;

const SURF_STRIDE: usize = 7;
const S_START: usize = 0;
const S_COUNT: usize = 1;
const S_AREA: usize = 2;
const S_AR_EFF: usize = 3;
const S_OSWALD: usize = 4;
const S_COS_SWEEP: usize = 5;
const S_ROLE: usize = 6;

const ST_STRIDE: usize = 15;
const ST_BETA_NOW: usize = 0;
const ST_RAW_TORQUE: usize = 1;
const ST_RAW_TORQUE_VALID: usize = 2;
const ST_THRUST: usize = 3;
const ST_TORQUE: usize = 4;
const ST_VSLIP: usize = 5;
const ST_VSWIRL: usize = 6;
const ST_RPM: usize = 7;
const ST_TIP_MACH: usize = 8;
const ST_FX: usize = 9; // fx fy fz mx my mz (9..14)

const MS_DOWNWASH_LAG: usize = 0; // model-state block after props + surfaces
const MS_WING_CL: usize = 1;
const MS_MEAN_STALL: usize = 2;
const MS_MAX_STALL: usize = 3;
const MS_ROOT_STALL: usize = 4;
const MS_TIP_STALL: usize = 5;
const MS_TOTAL_CL: usize = 6;
const MS_TOTAL_CD: usize = 7;

const OUT_STRIDE: usize = 15;
const O_FX: usize = 0; // fx fy fz mx my mz (0..5)
const O_PROP_FX: usize = 6; // propFx propFy propFz propMx propMy propMz (6..11)
const O_CL: usize = 12;
const O_CD: usize = 13;
const O_STALL: usize = 14;

const TEL_STRIDE: usize = 15; // fx fy fz lx ly lz dx dy dz alpha cl cd stall inPropwash ge
const T_IN_PROPWASH: usize = 13;
const T_GE: usize = 14;

const IN_STRIDE: usize = 33;
const I_VBX: usize = 0; // vb (0..2)
const I_WX: usize = 3; // w (3..5)
const I_QX: usize = 6; // quat (6..9)
const I_HAS_QUAT: usize = 10;
const I_AGL: usize = 11;
const I_CGDX: usize = 12;
const I_RHO: usize = 13;
const I_A_SOUND: usize = 14;
const I_T: usize = 15;
const I_DT: usize = 16;
const I_CTRL: usize = 17; // de da dr flaps slats spoilers rollSpoilL rollSpoilR gearPos vtailL vtailR ctrlScale dampScale (17..29)
const I_UPDATE_STATE: usize = 30;
const I_SYNC_SURF: usize = 31;
const I_NPROPS_IN: usize = 32; // 0 = propsInput null (skip), else number of provided inputs
const IN_PROP_STRIDE: usize = 6; // rpm, powerAvailFlag, powerAvail, thrustRefFlag, thrustRef, matchEngineThrust

// Control surface types (serializer must use the same codes)
const CT_AILERON: f64 = 0.0;
const CT_FLAP: f64 = 1.0;
const CT_SLAT: f64 = 2.0;
const CT_SPOILER: f64 = 3.0;
const CT_ROLL_SPOILER: f64 = 4.0;
const CT_ELEVATOR: f64 = 5.0;
const CT_RUDDER: f64 = 6.0;
const CT_RUDDERVATOR: f64 = 7.0;
const CT_ELEVON: f64 = 8.0;
const CT_ALL_MOVING: f64 = 9.0;

// Element roles
const ROLE_WING: f64 = 0.0;
const ROLE_VFIN: f64 = 3.0;

// All addressing below is in f64-slot units; modelPtr is byte-aligned to 8.
#[inline(always)]
unsafe fn ld(s: usize, off: usize) -> f64 {
    *(((s + off) << 3) as *const f64)
}

#[inline(always)]
unsafe fn st(s: usize, off: usize, v: f64) {
    *(((s + off) << 3) as *mut f64) = v;
}

// Per-prop station block offset inside the STATIONS region (slot units).
unsafe fn prop_station_off(b: usize, pi: usize) -> usize {
    let mut off = ld(b, HDR_OFF_STATIONS) as usize;
    let props = ld(b, HDR_PROP_OFF) as usize;
    for k in 0..pi {
        let nrad = ld(b, props + k * PROP_HDR + P_NRAD) as usize;
        let naz = ld(b, props + k * PROP_HDR + P_NAZ) as usize;
        off += nrad * 4 + naz * 2;
    }
    off
}

#[no_mangle]
pub extern "C" fn bet_airfoil_count() -> u32 {
    AIRFOILS.len() as u32
}

#[no_mangle]
pub extern "C" fn bet_alloc(nbytes: i32) -> i32 {
    unsafe {
        let layout = std::alloc::Layout::from_size_align(nbytes as usize, 8).unwrap();
        std::alloc::alloc(layout) as i32
    }
}

// Zero the mutable state region; called once per model.
#[no_mangle]
pub extern "C" fn bet_model_init(model: i32) {
    unsafe {
        let b = (model as usize) >> 3;
        let nprop = ld(b, HDR_NPROP) as usize;
        let nsurf = ld(b, HDR_NSURF) as usize;
        let state = ld(b, HDR_OFF_STATE) as usize;
        let state_len = nprop * ST_STRIDE + nsurf + 8;
        for i in 0..state_len {
            st(b, state + i, 0.0);
        }
        let props = ld(b, HDR_PROP_OFF) as usize;
        for pi in 0..nprop {
            let beta_fixed = ld(b, props + pi * PROP_HDR + P_BETA_FIXED);
            st(b, state + pi * ST_STRIDE + ST_BETA_NOW, beta_fixed);
        }
    }
}

// Mirrors BladeElementModel.reset() exactly (leaves rpm/tipMach/rawTorque/f-m untouched).
#[no_mangle]
pub extern "C" fn bet_model_reset(model: i32) {
    unsafe {
        let b = (model as usize) >> 3;
        let nprop = ld(b, HDR_NPROP) as usize;
        let nsurf = ld(b, HDR_NSURF) as usize;
        let state = ld(b, HDR_OFF_STATE) as usize;
        let props = ld(b, HDR_PROP_OFF) as usize;
        for pi in 0..nprop {
            let s = state + pi * ST_STRIDE;
            st(b, s + ST_BETA_NOW, ld(b, props + pi * PROP_HDR + P_BETA_FIXED));
            st(b, s + ST_THRUST, 0.0);
            st(b, s + ST_TORQUE, 0.0);
            st(b, s + ST_VSLIP, 0.0);
            st(b, s + ST_VSWIRL, 0.0);
        }
        for si in 0..nsurf {
            st(b, state + nprop * ST_STRIDE + si, 0.0);
        }
        let ms = state + nprop * ST_STRIDE + nsurf;
        for k in 0..6 {
            st(b, ms + k, 0.0);
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn bet_evaluate(model: i32) {
    let b = (model as usize) >> 3;
    let _nelem = ld(b, HDR_NELEM) as usize;
    let nsurf = ld(b, HDR_NSURF) as usize;
    let nprop = ld(b, HDR_NPROP) as usize;
    let props = ld(b, HDR_PROP_OFF) as usize;
    let elems = ld(b, HDR_ELEM_OFF) as usize;
    let ctrls = ld(b, HDR_CTRL_OFF) as usize;
    let surfs = ld(b, HDR_SURF_OFF) as usize;
    let state = ld(b, HDR_OFF_STATE) as usize;
    let output = ld(b, HDR_OFF_OUTPUT) as usize;
    let tel = ld(b, HDR_OFF_ELEMTEL) as usize;
    let inp = ld(b, HDR_OFF_INPUT) as usize;
    let model_state = state + nprop * ST_STRIDE + nsurf;

    let ref_s = ld(b, HDR_REFS);
    let ref_b = ld(b, HDR_REFS + 1);
    let ref_c = ld(b, HDR_REFS + 2);
    let wing_area = ld(b, HDR_REFS + 3);
    let wing_mean_x = ld(b, HDR_REFS + 4);
    let wing_mean_y = ld(b, HDR_REFS + 5);
    let wing_ar = ld(b, HDR_REFS + 6);
    let dx_tail = ld(b, HDR_REFS + 7);

    let vbx = ld(b, inp + I_VBX);
    let vby = ld(b, inp + I_VBX + 1);
    let vbz = ld(b, inp + I_VBX + 2);
    let wx = ld(b, inp + I_WX);
    let wy = ld(b, inp + I_WX + 1);
    let wz = ld(b, inp + I_WX + 2);
    let agl = ld(b, inp + I_AGL);
    let cg_dx = ld(b, inp + I_CGDX);
    let rho = ld(b, inp + I_RHO);
    let a_sound = ld(b, inp + I_A_SOUND);
    let at_t = ld(b, inp + I_T);
    let dt = ld(b, inp + I_DT);
    let update_state = ld(b, inp + I_UPDATE_STATE) != 0.0;
    let sync_surf = ld(b, inp + I_SYNC_SURF) != 0.0;

    for i in 0..OUT_STRIDE {
        st(b, output + i, 0.0);
    }

    let mu = air_viscosity(at_t);

    // ----- Propeller BEMT (exact port of evalPropellers) -----
    let props_enc = ld(b, inp + I_NPROPS_IN); // 0 => propsInput null, else count+1
    if nprop > 0 && props_enc > 0.0 {
        let n_props_in = (props_enc - 1.0) as usize;
        let pin = inp + IN_STRIDE;
        for pi in 0..nprop {
            let s = state + pi * ST_STRIDE;
            let pr = props + pi * PROP_HDR;
            if pi >= n_props_in {
                st(b, s + ST_THRUST, 0.0);
                st(b, s + ST_TORQUE, 0.0);
                st(b, s + ST_VSLIP, 0.0);
                st(b, s + ST_VSWIRL, 0.0);
                continue;
            }
            let pbase = pin + pi * IN_PROP_STRIDE;
            let rpm = f64::max(0.0, ld(b, pbase));
            let omega = rpm * (PI / 30.0);
            st(b, s + ST_RPM, rpm);

            if omega < 5.0 {
                st(b, s + ST_THRUST, 0.0);
                st(b, s + ST_TORQUE, 0.0);
                st(b, s + ST_VSLIP, 0.0);
                st(b, s + ST_VSWIRL, 0.0);
                for k in 0..6 {
                    st(b, s + ST_FX + k, 0.0);
                }
                continue;
            }

            let hx = ld(b, pr + P_HX);
            let hy = ld(b, pr + P_HX + 1);
            let hz = ld(b, pr + P_HX + 2);
            let rx_h = hx - cg_dx;
            let ry_h = hy;
            let rz_h = hz;
            let vhx = vbx + (wy * rz_h - wz * ry_h);
            let vhy = vby + (wz * rx_h - wx * rz_h);
            let vhz = vbz + (wx * ry_h - wy * rx_h);
            let v_axial = f64::max(-5.0, vhx);

            let mut d_beta = 0.0;
            let v_disk_base = f64::max(0.0, v_axial);
            let t_est = f64::max(
                0.0,
                if ld(b, pbase + 3) != 0.0 {
                    ld(b, pbase + 4)
                } else {
                    ld(b, s + ST_THRUST)
                },
            );
            let disk_area = ld(b, pr + P_DISK_AREA);
            let mut v_ind_mean = 0.5
                * (-v_disk_base + (v_disk_base * v_disk_base + 2.0 * t_est / f64::max(0.05, rho * disk_area)).sqrt());
            v_ind_mean = clamp(v_ind_mean, 0.0, 55.0);

            let constant_speed = ld(b, pr + P_CONST_SPEED) != 0.0;
            let beta_min = ld(b, pr + P_BETA_MIN);
            let beta_max = ld(b, pr + P_BETA_MAX);
            let beta_fixed = ld(b, pr + P_BETA_FIXED);
            if constant_speed && ld(b, pbase + 1) != 0.0 && omega > 20.0 {
                let beta_flow = clamp(
                    (v_disk_base + v_ind_mean).atan2(f64::max(10.0, 0.75 * omega * ld(b, pr + P_R))) + 5.0 * D2R,
                    beta_min,
                    beta_max,
                );
                if dt <= 0.0 {
                    st(b, s + ST_BETA_NOW, beta_flow);
                } else {
                    let q_target = f64::max(0.0, ld(b, pbase + 2)) / omega;
                    let q_ref = if ld(b, s + ST_RAW_TORQUE_VALID) != 0.0 {
                        ld(b, s + ST_RAW_TORQUE)
                    } else {
                        ld(b, s + ST_TORQUE)
                    };
                    let q_err = q_target - q_ref;
                    let gov_rate = clamp(q_err / f64::max(400.0, q_target + 200.0), -1.0, 1.0) * 0.25;
                    let beta_target = clamp(beta_flow + gov_rate * 0.005, beta_min, beta_max);
                    let beta_now = ld(b, s + ST_BETA_NOW);
                    st(b, s + ST_BETA_NOW, beta_now + (beta_target - beta_now) * f64::min(1.0, dt * 3.0));
                }
                d_beta = ld(b, s + ST_BETA_NOW) - beta_fixed;
            } else {
                st(b, s + ST_BETA_NOW, beta_fixed);
            }

            let dir = ld(b, pr + P_DIR);
            let n_b = ld(b, pr + P_NBLADES);
            let r_prop = ld(b, pr + P_R);
            let r_hub = ld(b, pr + P_RHUB);
            let swirl_gain = ld(b, pr + P_SWIRL_GAIN);
            let foil = &AIRFOILS[ld(b, pr + P_FOIL_ID) as usize];
            let n_az = ld(b, pr + P_NAZ) as usize;
            let n_rad = ld(b, pr + P_NRAD) as usize;
            let st_off = prop_station_off(b, pi);
            let az_weight = n_b / n_az as f64;

            let mut t_tot = 0.0;
            let mut q_tot = 0.0;
            let mut fy_tot = 0.0;
            let mut fz_tot = 0.0;
            let mut mx_tot = 0.0;
            let mut my_tot = 0.0;
            let mut mz_tot = 0.0;

            for j in 0..n_rad {
                let sb = st_off + j * 4;
                let r = ld(b, sb);
                let dr = ld(b, sb + 1);
                let chord = ld(b, sb + 2);
                let beta = ld(b, sb + 3) + d_beta;
                let v_tan_rot = omega * r;
                let sin_phi_est = f64::max(
                    0.08,
                    (v_disk_base + v_ind_mean)
                        / ((v_disk_base + v_ind_mean) * (v_disk_base + v_ind_mean)
                            + f64::max(1.0, v_tan_rot) * f64::max(1.0, v_tan_rot)).sqrt(),
                );
                let f_tip = (n_b * 0.5) * (r_prop - r) / f64::max(0.01, r * sin_phi_est);
                let f_hub = (n_b * 0.5) * (r - r_hub) / f64::max(0.01, r * sin_phi_est);
                let f_prandtl = clamp(
                    (2.0 / PI)
                        * clamp(f64::exp(-f64::min(20.0, f_tip)), 0.0, 0.9999).acos()
                        * (2.0 / PI)
                        * clamp(f64::exp(-f64::min(20.0, f_hub)), 0.0, 0.9999).acos(),
                    0.15,
                    1.0,
                );

                for k in 0..n_az {
                    let az = st_off + n_rad * 4 + k * 2;
                    let az_cos = ld(b, az);
                    let az_sin = ld(b, az + 1);
                    let dy = r * az_cos;
                    let dz = r * az_sin;
                    let ty = -dir * az_sin;
                    let tz = dir * az_cos;

                    let v_tan_air = v_tan_rot - (vhy * ty + vhz * tz);
                    let v_ax_local = v_axial + v_ind_mean * f_prandtl;
                    let v_mag = (v_ax_local * v_ax_local + v_tan_air * v_tan_air).sqrt();
                    if v_mag < 0.5 {
                        continue;
                    }
                    let phi = v_ax_local.atan2(f64::max(0.5, v_tan_air));
                    let alpha_b = beta - phi;
                    let re = rho * v_mag * chord / mu;
                    let m_loc = v_mag / a_sound;

                    let mut af = AfResult::default();
                    eval_airfoil(foil, alpha_b, re, m_loc, m_loc, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, &mut af);

                    let qd_a = 0.5 * rho * v_mag * v_mag * chord * dr * az_weight * f_prandtl;
                    let (sin_p, cos_p) = phi.sin_cos();
                    let d_t = qd_a * (af.cl * cos_p - af.cd * sin_p);
                    let d_ftan = qd_a * (af.cl * sin_p + af.cd * cos_p);
                    let d_fy = -d_ftan * ty;
                    let d_fz = -d_ftan * tz;

                    t_tot += d_t;
                    q_tot += d_ftan * r;
                    fy_tot += d_fy;
                    fz_tot += d_fz;

                    let ex = rx_h;
                    let ey = ry_h + dy;
                    let ez = rz_h + dz;
                    mx_tot += ey * d_fz - ez * d_fy;
                    my_tot += ez * d_t - ex * d_fz;
                    mz_tot += ex * d_fy - ey * d_t;
                }
            }

            st(b, s + ST_RAW_TORQUE, q_tot);
            st(b, s + ST_RAW_TORQUE_VALID, 1.0);
            if ld(b, pbase + 3) != 0.0 && t_tot.abs() > 10.0 && ld(b, pbase + 5) != 0.0 {
                let scale = clamp(ld(b, pbase + 4) / t_tot, 0.25, 2.6);
                t_tot *= scale;
                q_tot *= scale;
                fy_tot *= scale;
                fz_tot *= scale;
                mx_tot *= scale;
                my_tot *= scale;
                mz_tot *= scale;
            }

            // Gyroscopic precession: M_gyro = -(w_body x L_prop)
            let lx = dir * ld(b, pr + P_INERTIA) * omega;
            my_tot += -wz * lx;
            mz_tot += wy * lx;

            let t_pos = f64::max(0.0, t_tot);
            let v_ind_solved = 0.5
                * (-v_disk_base + (v_disk_base * v_disk_base + 2.0 * t_pos / f64::max(0.05, rho * disk_area)).sqrt());
            st(b, s + ST_VSLIP, 1.65 * v_ind_solved);
            st(
                b,
                s + ST_VSWIRL,
                clamp(
                    swirl_gain * dir
                        * (q_tot
                            / f64::max(10.0, rho * disk_area * f64::max(8.0, v_disk_base + v_ind_solved) * r_prop * 0.7)),
                    -22.0,
                    22.0,
                ),
            );
            st(b, s + ST_THRUST, t_tot);
            st(b, s + ST_TORQUE, q_tot);
            st(b, s + ST_TIP_MACH, (v_axial * v_axial + (omega * r_prop) * (omega * r_prop)).sqrt() / a_sound);
            st(b, s + ST_FX, t_tot);
            st(b, s + ST_FX + 1, fy_tot);
            st(b, s + ST_FX + 2, fz_tot);
            st(b, s + ST_FX + 3, mx_tot);
            st(b, s + ST_FX + 4, my_tot);
            st(b, s + ST_FX + 5, mz_tot);

            for k in 0..6 {
                st(b, output + O_PROP_FX + k, ld(b, output + O_PROP_FX + k) + ld(b, s + ST_FX + k));
            }
        }
    }

    // ----- Wing-to-tail downwash with physical transport lag -----
    let eps_target = (2.0 * ld(b, model_state + MS_WING_CL)) / (PI * f64::max(1.5, wing_ar));
    let mut eps_tail = ld(b, model_state + MS_DOWNWASH_LAG);
    if update_state && dt > 0.0 {
        let v0 = (vbx * vbx + vby * vby + vbz * vbz).sqrt();
        if v0 > 5.0 {
            let tau_lag = clamp(dx_tail / f64::max(v0, 15.0), 0.02, 0.35);
            let lag = ld(b, model_state + MS_DOWNWASH_LAG);
            let new_lag = lag + (eps_target - lag) * f64::min(1.0, dt / tau_lag);
            st(b, model_state + MS_DOWNWASH_LAG, new_lag);
            eps_tail = new_lag;
        } else {
            eps_tail = eps_target;
        }
    } else {
        eps_tail = eps_target;
    }

    let v = (vbx * vbx + vby * vby + vbz * vbz).sqrt();
    let mach = v / a_sound;
    let ctrl_scale = ld(b, inp + I_CTRL + 11);
    let dmp = ld(b, inp + I_CTRL + 12);
    let body_alpha = if v > 0.5 { (-vby).atan2(vbx) } else { 0.0 };
    let body_beta = if v > 0.5 { clamp(vbz / v, -1.0, 1.0).asin() } else { 0.0 };

    let (mut wyx, mut wyy, mut wyz) = (0.0, 1.0, 0.0);
    if ld(b, inp + I_HAS_QUAT) != 0.0 {
        let qx = ld(b, inp + I_QX);
        let qy = ld(b, inp + I_QX + 1);
        let qz = ld(b, inp + I_QX + 2);
        let qw = ld(b, inp + I_QX + 3);
        wyx = 2.0 * (qx * qy + qw * qz);
        wyy = 1.0 - 2.0 * (qx * qx + qz * qz);
        wyz = 2.0 * (qy * qz - qw * qx);
    }

    let mut wing_lift_sum = 0.0;
    let mut wing_stall_sum = 0.0;
    let mut wing_area_weight = 0.0;
    let mut root_stall_sum = 0.0;
    let mut root_area_weight = 0.0;
    let mut tip_stall_sum = 0.0;
    let mut tip_area_weight = 0.0;
    let mut max_stall = 0.0;
    let q_ref = 0.5 * rho * v * v;

    let mut af = AfResult::default();

    for si in 0..nsurf {
        let sb = surfs + si * SURF_STRIDE;
        let lift_res =
            residual_finite_factor(ld(b, sb + S_AR_EFF), ld(b, sb + S_OSWALD), ld(b, sb + S_COS_SWEEP), mach);
        let start = ld(b, sb + S_START) as usize;
        let count = ld(b, sb + S_COUNT) as usize;
        let mut surf_lift = 0.0;

        for ei in 0..count {
            let e = elems + (start + ei) * ELEM_STRIDE;
            let el_px = ld(b, e + E_PX);
            let el_py = ld(b, e + E_PX + 1);
            let el_pz = ld(b, e + E_PX + 2);
            let rx = el_px - cg_dx;
            let ry = el_py;
            let rz = el_pz;

            let mut vx = vbx + dmp * (wy * rz - wz * ry);
            let mut vy = vby + dmp * (wz * rx - wx * rz);
            let mut vz = vbz + dmp * (wx * ry - wy * rx);

            // Upstream propeller spiraling slipstream injection
            let mut in_wash = 0.0;
            for pi in 0..nprop {
                let s = state + pi * ST_STRIDE;
                let pr = props + pi * PROP_HDR;
                let v_slip = ld(b, s + ST_VSLIP);
                if v_slip <= 0.1 {
                    continue;
                }
                let dx_behind = ld(b, pr + P_HX) - el_px;
                if dx_behind <= 0.05 {
                    continue;
                }
                let pr_r = ld(b, pr + P_R);
                let r_stream = pr_r * (0.94 - 0.12 * smooth(0.0, pr_r * 4.0, dx_behind));
                let dy_w = el_py - ld(b, pr + P_HX + 1);
                let dz_w = el_pz - ld(b, pr + P_HX + 2);
                let r_dist = (dy_w * dy_w + dz_w * dz_w).sqrt();
                if r_dist < r_stream * 1.15 {
                    let w_fac = 1.0 - smooth(r_stream * 0.72, r_stream * 1.15, r_dist);
                    let decay = 1.0 / (1.0 + 0.035 * dx_behind / f64::max(0.5, pr_r));
                    let f_w = w_fac * decay;
                    in_wash = f64::max(in_wash, f_w);
                    vx += v_slip * f_w;
                    let inv_r = 1.0 / f64::max(0.25 * pr_r, r_dist);
                    let swirl_mag = ld(b, s + ST_VSWIRL) * f_w * f64::min(1.0, r_dist / (0.45 * pr_r));
                    vy += swirl_mag * dz_w * inv_r;
                    vz -= swirl_mag * dy_w * inv_r;
                }
            }

            // Wing-to-tail downwash & T-tail deep-stall wake blanking
            let mut q_wake = 1.0;
            let h_elem = f64::max(0.25, agl + wyx * rx + wyy * ry + wyz * rz);
            let mut r16 = 16.0 * h_elem / ref_b;
            r16 *= r16;
            let ge = r16 / (1.0 + r16);
            let gnd = 1.0 - ge;

            if ld(b, e + E_DW_RECEIVES) != 0.0 {
                let eps_local = clamp(eps_tail * ge, -0.35, 0.35);
                vy += f64::max(0.0, vx) * eps_local.tan();
                if ld(b, e + E_TTAIL) != 0.0 && body_alpha > 0.22 {
                    let dx_w = f64::max(1.0, wing_mean_x - el_px);
                    let wake_y = wing_mean_y + dx_w * (body_alpha - eps_local * 0.5).tan();
                    let sep = (el_py - wake_y).abs();
                    let blank = (1.0 - smooth(0.4, 1.8, sep)) * smooth(0.22, 0.42, body_alpha);
                    q_wake = 1.0 - 0.55 * blank;
                }
            }

            // Project local velocity onto the element's 2D section plane
            let el_ux = ld(b, e + E_UX);
            let el_uy = ld(b, e + E_UX + 1);
            let el_uz = ld(b, e + E_UX + 2);
            let el_nx = ld(b, e + E_NX);
            let el_ny = ld(b, e + E_NX + 1);
            let el_nz = ld(b, e + E_NX + 2);
            let el_sx = ld(b, e + E_SX);
            let el_sy = ld(b, e + E_SX + 1);
            let el_sz = ld(b, e + E_SX + 2);
            let vu = vx * el_ux + vy * el_uy + vz * el_uz;
            let vn = vx * el_nx + vy * el_ny + vz * el_nz;
            let v2 = vu * vu + vn * vn;
            let tb = tel + (start + ei) * TEL_STRIDE;
            if v2 < 0.04 {
                for k in 0..TEL_STRIDE {
                    st(b, tb + k, 0.0);
                }
                st(b, tb + T_IN_PROPWASH, in_wash);
                st(b, tb + T_GE, ge);
                continue;
            }
            let v_sec = v2.sqrt();
            let alpha_geo = (-vn).atan2(vu);

            // Control surface deflections covering this blade element
            let mut d_alpha0 = 0.0;
            let mut d_alpha_stall = 0.0;
            let mut d_cl_max = 0.0;
            let mut d_cd_surf = 0.0;
            let mut d_cm_surf = 0.0;
            let mut spoiler = 0.0;
            let mut all_moving_rad = 0.0;
            // E_CTRL_OFF is an absolute slot offset into the control region
            let ctrl_off = ld(b, e + E_CTRL_OFF) as usize;
            let ctrl_cnt = ld(b, e + E_CTRL_CNT) as usize;
            let el_side = ld(b, e + E_SIDE);
            for ci in 0..ctrl_cnt {
                let c = ctrl_off + ci * CTRL_STRIDE;
                let cov = ld(b, c + C_COV);
                let c_type = ld(b, c + C_TYPE);
                if c_type == CT_AILERON {
                    let def = ld(b, inp + I_CTRL + 1) * ld(b, c + C_SIGN) * ctrl_scale;
                    d_alpha0 += def * ld(b, c + C_TAU) * ld(b, c + C_GAIN) * cov;
                    d_cd_surf += 0.015 * def.abs() * cov;
                    d_cm_surf -= 0.14 * def * cov;
                } else if c_type == CT_FLAP {
                    let fl_rad = ld(b, inp + I_CTRL + 3);
                    let fl = clamp(fl_rad / f64::max(1e-3, ld(b, c + C_MAX_RAD)), 0.0, 1.2);
                    d_alpha0 += fl_rad * ld(b, c + C_TAU) * ld(b, c + C_GAIN) * cov;
                    d_cl_max += ld(b, c + C_DCL_MAX) * fl * cov;
                    d_cd_surf += ld(b, c + C_DCD) * fl * fl * cov;
                    d_cm_surf += ld(b, c + C_DCM) * fl * cov;
                } else if c_type == CT_SLAT {
                    let sl = clamp(ld(b, inp + I_CTRL + 4) / f64::max(1e-3, ld(b, c + C_MAX_RAD)), 0.0, 1.2);
                    d_alpha_stall += ld(b, c + C_DALPHA_STALL) * sl * cov;
                    d_cl_max += ld(b, c + C_DCL_MAX) * sl * cov;
                    d_cd_surf += ld(b, c + C_DCD) * sl * cov;
                } else if c_type == CT_SPOILER {
                    spoiler = f64::max(spoiler, ld(b, inp + I_CTRL + 5) * ld(b, c + C_GAIN) * cov);
                } else if c_type == CT_ROLL_SPOILER {
                    let rs = if el_side < 0.0 { ld(b, inp + I_CTRL + 6) } else { ld(b, inp + I_CTRL + 7) };
                    spoiler = f64::max(spoiler, rs * ld(b, c + C_GAIN) * cov);
                } else if c_type == CT_ELEVATOR {
                    let def = -ld(b, inp + I_CTRL) * ld(b, c + C_SIGN) * ctrl_scale;
                    d_alpha0 += def * ld(b, c + C_TAU) * ld(b, c + C_GAIN) * cov;
                    d_cd_surf += 0.012 * def.abs() * cov;
                    d_cm_surf -= 0.10 * def * cov;
                } else if c_type == CT_RUDDER {
                    let def = -ld(b, inp + I_CTRL + 2) * ld(b, c + C_SIGN) * ctrl_scale;
                    d_alpha0 += def * ld(b, c + C_TAU) * ld(b, c + C_GAIN) * cov;
                    d_cd_surf += 0.014 * def.abs() * cov;
                } else if c_type == CT_RUDDERVATOR {
                    let v_l = ld(b, inp + I_CTRL + 9);
                    let v_r = ld(b, inp + I_CTRL + 10);
                    let sym = 0.5 * (v_l + v_r);
                    let diff = if el_side < 0.0 { 0.5 * (v_l - v_r) } else { -0.5 * (v_l - v_r) };
                    let def = -(sym * ld(b, c + C_GAIN) + diff * ld(b, c + C_YAW_GAIN)) * ld(b, c + C_SIGN) * ctrl_scale;
                    d_alpha0 += def * ld(b, c + C_TAU) * cov;
                    d_cd_surf += 0.014 * def.abs() * cov;
                } else if c_type == CT_ELEVON {
                    let def = (-ld(b, inp + I_CTRL) * ld(b, c + C_GAIN)
                        + ld(b, inp + I_CTRL + 1) * ld(b, c + C_SIGN) * ld(b, c + C_ROLL_GAIN))
                        * ctrl_scale;
                    d_alpha0 += def * ld(b, c + C_TAU) * cov;
                    d_cd_surf += 0.012 * def.abs() * cov;
                    d_cm_surf += ld(b, c + C_DCM) * ld(b, inp + I_CTRL) * ctrl_scale * cov;
                } else {
                    // allMoving
                    all_moving_rad +=
                        -ld(b, inp + I_CTRL + 2) * ld(b, c + C_SIGN) * ld(b, c + C_GAIN) * ctrl_scale * cov;
                }
            }

            // Finite-wing induced angle alpha_i (lifting-line fixed point)
            let alpha_in = alpha_geo + all_moving_rad;
            let m_loc = v_sec / a_sound;
            let mn = m_loc * ld(b, e + E_COS_SWEEP);
            let pg_est = if mn < 0.86 {
                1.0 / (1.0 - f64::min(mn, 0.82) * f64::min(mn, 0.82)).sqrt()
            } else if mn < 1.20 {
                1.55
            } else {
                clamp(4.0 / (f64::max(0.55, (mn * mn - 1.0).sqrt()) * 5.8), 0.16, 1.55)
            };
            let a2d = 6.0 * clamp(pg_est, 0.16, 1.80) * lift_res;
            let pi_a_re = PI * f64::max(1.2, ld(b, e + E_AR_EFF)) * ld(b, e + E_OSWALD);
            let foil = &AIRFOILS[ld(b, e + E_FOIL_ID) as usize];
            let alpha0_foil = 0.5 * (foil.low.alpha0 + foil.high.alpha0);
            let cl3d_est = clamp((a2d / (1.0 + a2d / pi_a_re)) * (alpha_in - alpha0_foil + d_alpha0), -2.2, 2.8);
            let alpha_ind = clamp((cl3d_est / pi_a_re) * ge, -0.35, 0.35);
            let alpha_eff = alpha_in - alpha_ind * (1.0 - smooth(0.35, 0.85, alpha_in.abs()));

            // 2D airfoil at local Re and sweep-corrected normal Mach
            let re = rho * v_sec * ld(b, e + E_CHORD) / mu;
            eval_airfoil(
                foil,
                alpha_eff,
                re,
                mn,
                m_loc,
                d_alpha0,
                d_alpha_stall,
                d_cl_max,
                d_cd_surf,
                d_cm_surf,
                spoiler,
                ld(b, e + E_VORTEX_K),
                &mut af,
            );

            let stall = af.stall;
            let cl3d = af.cl * lerp(lift_res, 1.0, stall) * ld(b, e + E_TIP_LOSS) * (1.0 + 0.10 * gnd * (1.0 - stall));
            let ai = alpha_ind * (1.0 - stall);
            let (sin_ai, cos_ai) = ai.sin_cos();
            let cd_total = af.cd + f64::max(0.0, cl3d * sin_ai);
            let cl_net = cl3d * cos_ai;

            // Swept-wing sideslip coupling
            let el_role = ld(b, e + E_ROLE);
            let mut sweep_fac = 1.0;
            if el_role != ROLE_VFIN && el_side != 0.0 && el_sx.abs() > 0.05 {
                sweep_fac = clamp(1.0 + 0.65 * el_side * (-el_sx) * (vz / f64::max(v_sec, 5.0)), 0.70, 1.30);
            }
            let qd_s = 0.5 * rho * v2 * ld(b, e + E_AREA) * q_wake * sweep_fac * sweep_fac;
            let inv_v = 1.0 / v_sec;
            let du = vu * inv_v;
            let dn = vn * inv_v;
            let drag_dir_x = -(du * el_ux + dn * el_nx);
            let drag_dir_y = -(du * el_uy + dn * el_ny);
            let drag_dir_z = -(du * el_uz + dn * el_nz);
            let lift_dir_x = -dn * el_ux + du * el_nx;
            let lift_dir_y = -dn * el_uy + du * el_ny;
            let lift_dir_z = -dn * el_uz + du * el_nz;

            let l_mag = qd_s * cl_net;
            let d_mag = qd_s * cd_total;
            let lx = lift_dir_x * l_mag;
            let ly = lift_dir_y * l_mag;
            let lz = lift_dir_z * l_mag;
            let dx = drag_dir_x * d_mag;
            let dy = drag_dir_y * d_mag;
            let dz = drag_dir_z * d_mag;
            let fx = lx + dx;
            let fy = ly + dy;
            let fz = lz + dz;

            st(b, output + O_FX, ld(b, output + O_FX) + fx);
            st(b, output + O_FX + 1, ld(b, output + O_FX + 1) + fy);
            st(b, output + O_FX + 2, ld(b, output + O_FX + 2) + fz);

            // Moment about CG including transonic AC shift
            let ac_shift = af.ac_shift;
            let chord = ld(b, e + E_CHORD);
            let ac_x = rx - ac_shift * chord * el_ux;
            let ac_y = ry - ac_shift * chord * el_uy;
            let ac_z = rz - ac_shift * chord * el_uz;
            st(b, output + O_FX + 3, ld(b, output + O_FX + 3) + (ac_y * fz - ac_z * fy));
            st(b, output + O_FX + 4, ld(b, output + O_FX + 4) + (ac_z * fx - ac_x * fz));
            st(b, output + O_FX + 5, ld(b, output + O_FX + 5) + (ac_x * fy - ac_y * fx));

            // Section pitching moment + chordwise rotational pitch-rate damping (Theodorsen)
            let s_sign = if el_role == ROLE_VFIN {
                0.0
            } else if el_side >= 0.0 {
                1.0
            } else {
                -1.0
            };
            if s_sign != 0.0 {
                let q_loc = (wx * el_sx + wy * el_sy + wz * el_sz) * s_sign;
                let d_cm_rot = -0.55 * (chord / f64::max(v_sec, 15.0)) * q_loc * dmp * (1.0 - 0.5 * stall);
                let m_sec = qd_s * chord * (af.cm + d_cm_rot);
                st(b, output + O_FX + 3, ld(b, output + O_FX + 3) + m_sec * el_sx * s_sign);
                st(b, output + O_FX + 4, ld(b, output + O_FX + 4) + m_sec * el_sy * s_sign);
                st(b, output + O_FX + 5, ld(b, output + O_FX + 5) + m_sec * el_sz * s_sign);
            }

            let eta = ld(b, e + E_ETA);
            let area = ld(b, e + E_AREA);
            surf_lift += cl_net * area;
            if el_role == ROLE_WING {
                wing_lift_sum += cl_net * area;
                wing_stall_sum += stall * area;
                wing_area_weight += area;
                if eta < 0.35 {
                    root_stall_sum += stall * area;
                    root_area_weight += area;
                }
                if eta > 0.65 {
                    tip_stall_sum += stall * area;
                    tip_area_weight += area;
                }
                if stall > max_stall {
                    max_stall = stall;
                }
            }

            // Element telemetry
            st(b, tb, fx);
            st(b, tb + 1, fy);
            st(b, tb + 2, fz);
            st(b, tb + 3, lx);
            st(b, tb + 4, ly);
            st(b, tb + 5, lz);
            st(b, tb + 6, dx);
            st(b, tb + 7, dy);
            st(b, tb + 8, dz);
            st(b, tb + 9, alpha_geo);
            st(b, tb + 10, cl_net);
            st(b, tb + 11, cd_total);
            st(b, tb + 12, stall);
            st(b, tb + T_IN_PROPWASH, in_wash);
            st(b, tb + T_GE, ge);
        }

        let surf_cl_now = clamp(surf_lift / f64::max(0.1, ld(b, sb + S_AREA)), -2.5, 3.0);
        if update_state || sync_surf {
            st(b, state + nprop * ST_STRIDE + si, surf_cl_now);
        }
    }

    // ----- 3D fuselage & nacelle body element aerodynamics -----
    if v > 0.5 {
        let fus = HDR_FUS;
        let fus_len = ld(b, fus);
        let side_area = ld(b, fus + 2);
        let plan_area = ld(b, fus + 3);
        let fus_cd0 = ld(b, fus + 5);
        let cd_wave_k = ld(b, fus + 6);
        let cd_wave_m0 = ld(b, fus + 7);
        let cd_cross = ld(b, fus + 8);
        let munk_pitch = ld(b, fus + 9);
        let munk_yaw = ld(b, fus + 10);
        let gear_cd = ld(b, fus + 11);
        let gear_y = ld(b, fus + 12);
        let gear_x = ld(b, fus + 13);

        let re_f = f64::max(1e5, rho * v * fus_len / mu);
        let cf_ratio = (1e7f64.log10() / re_f.log10()).powf(2.2);
        let sin_a = body_alpha.sin();
        let sin_b = body_beta.sin();
        let mut cd_wave_f = 0.0;
        if mach > cd_wave_m0 && cd_wave_k > 0.0 {
            let m_peak = if cd_wave_m0 < 0.86 { 1.07 } else { f64::max(cd_wave_m0 + 0.14, 1.08) };
            if mach <= m_peak {
                cd_wave_f = cd_wave_k * (mach - cd_wave_m0) * (mach - cd_wave_m0);
            } else {
                let cd_peak = cd_wave_k * (m_peak - cd_wave_m0) * (m_peak - cd_wave_m0);
                cd_wave_f = cd_peak * (0.02 + 0.98 * (m_peak * m_peak - 0.92).sqrt() / (mach * mach - 0.92).sqrt());
            }
        }
        let cd_gear = gear_cd * ld(b, inp + I_CTRL + 8);
        let cd_body = fus_cd0 * clamp(cf_ratio, 0.75, 1.35)
            + cd_wave_f
            + (cd_cross * (plan_area / ref_s)) * sin_a * sin_a * sin_a.abs()
            + (cd_cross * (side_area / ref_s)) * sin_b * sin_b * sin_b.abs();

        let inv_v = 1.0 / v;
        let dx_b = vbx * inv_v;
        let dy_b = vby * inv_v;
        let dz_b = vbz * inv_v;
        let q_s = q_ref * ref_s;
        let d_body = q_s * cd_body;
        st(b, output + O_FX, ld(b, output + O_FX) - dx_b * d_body);
        st(b, output + O_FX + 1, ld(b, output + O_FX + 1) - dy_b * d_body);
        st(b, output + O_FX + 2, ld(b, output + O_FX + 2) - dz_b * d_body);

        if cd_gear > 1e-5 {
            let d_g = q_s * cd_gear;
            let gx = gear_x - cg_dx;
            let gy = gear_y;
            let fgx = -dx_b * d_g;
            let fgy = -dy_b * d_g;
            let fgz = -dz_b * d_g;
            st(b, output + O_FX, ld(b, output + O_FX) + fgx);
            st(b, output + O_FX + 1, ld(b, output + O_FX + 1) + fgy);
            st(b, output + O_FX + 2, ld(b, output + O_FX + 2) + fgz);
            st(b, output + O_FX + 5, ld(b, output + O_FX + 5) + (gx * fgy - gy * fgx));
        }

        let cy_body = -(side_area / ref_s) * 0.45 * (2.0 * body_beta).sin();
        let cl_body = (plan_area / ref_s) * 0.28 * (2.0 * body_alpha).sin();
        st(b, output + O_FX + 2, ld(b, output + O_FX + 2) + q_s * cy_body);
        st(b, output + O_FX + 1, ld(b, output + O_FX + 1) + q_s * cl_body);
        st(b, output + O_FX + 5, ld(b, output + O_FX + 5) + q_s * ref_c * munk_pitch * (2.0 * body_alpha).sin());
        st(b, output + O_FX + 4, ld(b, output + O_FX + 4) - q_s * ref_b * munk_yaw * (2.0 * body_beta).sin());
    }

    let wing_cl = wing_lift_sum / wing_area;
    let mean_stall = if wing_area_weight > 0.0 { wing_stall_sum / wing_area_weight } else { 0.0 };
    if update_state {
        st(b, model_state + MS_WING_CL, wing_cl);
        st(b, model_state + MS_MEAN_STALL, mean_stall);
        st(b, model_state + MS_MAX_STALL, max_stall);
        st(
            b,
            model_state + MS_ROOT_STALL,
            if root_area_weight > 0.0 { root_stall_sum / root_area_weight } else { 0.0 },
        );
        st(
            b,
            model_state + MS_TIP_STALL,
            if tip_area_weight > 0.0 { tip_stall_sum / tip_area_weight } else { 0.0 },
        );
    } else if sync_surf {
        st(b, model_state + MS_WING_CL, wing_cl);
    }
    if q_ref > 1.0 {
        let q_s = q_ref * ref_s;
        let inv_v = 1.0 / v;
        let d_along =
            -(ld(b, output + O_FX) * vbx + ld(b, output + O_FX + 1) * vby + ld(b, output + O_FX + 2) * vbz) * inv_v;
        let (ba_sin, ba_cos) = body_alpha.sin_cos();
        let l_perp = ld(b, output + O_FX + 1) * ba_cos + ld(b, output + O_FX) * ba_sin;
        st(b, output + O_CL, l_perp / q_s);
        st(b, output + O_CD, d_along / q_s);
    }
    st(b, output + O_STALL, mean_stall);
    if update_state {
        st(b, model_state + MS_TOTAL_CL, ld(b, output + O_CL));
        st(b, model_state + MS_TOTAL_CD, ld(b, output + O_CD));
    }
}
