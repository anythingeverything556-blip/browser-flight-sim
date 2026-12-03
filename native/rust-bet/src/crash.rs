// Crash-side kernels for the BET wasm module: triangle-soup plane splitting and
// a rigid-body debris physics step. Both are exact numerical mirrors of the JS
// references in src/crash-engine.js (splitMeshPlaneJS / stepDebrisJS): f64
// intermediates, identical operation order, f32 mesh storage — bit-comparable
// within 1e-5 (asserted in test/crash-wasm-test.mjs).

// Splits every triangle by the plane (nx,ny,nz,d) with dot(p,n) - d sign tests.
//
//   verts : f32 xyz triplets, 9 floats per triangle (ntri triangles)
//   front : f32 output, capacity ntri * 18 (2 triangles per input per side)
//   back  : f32 output, same capacity
//   stats : u32[2] -> { front triangles, back triangles }
//
// A triangle cut by the plane yields a single triangle on the lone-sign side
// and two on the other, interpolated on the crossed edges. Returns 1 on success.
#[no_mangle]
pub extern "C" fn crash_split_plane(
    verts: i32,
    ntri: i32,
    nx: f64,
    ny: f64,
    nz: f64,
    d: f64,
    front: i32,
    back: i32,
    stats: i32,
) -> i32 {
    if verts == 0 || ntri < 0 || front == 0 || back == 0 || stats == 0 {
        return 0;
    }
    let n = ntri as usize;
    let v = unsafe { std::slice::from_raw_parts(verts as *const f32, n * 9) };
    let f = unsafe { std::slice::from_raw_parts_mut(front as *mut f32, n * 18) };
    let b = unsafe { std::slice::from_raw_parts_mut(back as *mut f32, n * 18) };
    let mut nf: usize = 0;
    let mut nb: usize = 0;

    let put = |arr: &mut [f32], o: usize, p: [f64; 3]| {
        arr[o] = p[0] as f32;
        arr[o + 1] = p[1] as f32;
        arr[o + 2] = p[2] as f32;
    };

    for t in 0..n {
        let o = t * 9;
        let px = v[o] as f64;
        let py = v[o + 1] as f64;
        let pz = v[o + 2] as f64;
        let qx = v[o + 3] as f64;
        let qy = v[o + 4] as f64;
        let qz = v[o + 5] as f64;
        let rx = v[o + 6] as f64;
        let ry = v[o + 7] as f64;
        let rz = v[o + 8] as f64;
        let s0 = px * nx + py * ny + pz * nz - d;
        let s1 = qx * nx + qy * ny + qz * nz - d;
        let s2 = rx * nx + ry * ny + rz * nz - d;
        let pos = (s0 > 0.0) as i32 + (s1 > 0.0) as i32 + (s2 > 0.0) as i32;
        let neg = (s0 < 0.0) as i32 + (s1 < 0.0) as i32 + (s2 < 0.0) as i32;
        if neg == 0 {
            let fo = nf * 9;
            put(f, fo, [px, py, pz]);
            put(f, fo + 3, [qx, qy, qz]);
            put(f, fo + 6, [rx, ry, rz]);
            nf += 1;
        } else if pos == 0 {
            let bo = nb * 9;
            put(b, bo, [px, py, pz]);
            put(b, bo + 3, [qx, qy, qz]);
            put(b, bo + 6, [rx, ry, rz]);
            nb += 1;
        } else if pos == 1 {
            // one positive vertex p, two negative q/r in cyclic order
            let (ip, iq, ir, sp, sq, sr): (usize, usize, usize, f64, f64, f64) = if s0 > 0.0 {
                (0, 1, 2, s0, s1, s2)
            } else if s1 > 0.0 {
                (1, 2, 0, s1, s2, s0)
            } else {
                (2, 0, 1, s2, s0, s1)
            };
            let (px, py, pz) = (v[o + ip * 3] as f64, v[o + ip * 3 + 1] as f64, v[o + ip * 3 + 2] as f64);
            let (qx, qy, qz) = (v[o + iq * 3] as f64, v[o + iq * 3 + 1] as f64, v[o + iq * 3 + 2] as f64);
            let (rx, ry, rz) = (v[o + ir * 3] as f64, v[o + ir * 3 + 1] as f64, v[o + ir * 3 + 2] as f64);
            let t1 = sp / (sp - sq);
            let i1 = [px + (qx - px) * t1, py + (qy - py) * t1, pz + (qz - pz) * t1];
            let t2 = sp / (sp - sr);
            let i2 = [px + (rx - px) * t2, py + (ry - py) * t2, pz + (rz - pz) * t2];
            let fo = nf * 9;
            put(f, fo, [px, py, pz]);
            put(f, fo + 3, i1);
            put(f, fo + 6, i2);
            nf += 1;
            let bo = nb * 9;
            put(b, bo, [qx, qy, qz]);
            put(b, bo + 3, [rx, ry, rz]);
            put(b, bo + 6, i2);
            put(b, bo + 9, [qx, qy, qz]);
            put(b, bo + 12, i2);
            put(b, bo + 15, i1);
            nb += 2;
        } else {
            // two positive vertices p/q, one negative n
            let (inn, ip, iq, sn, sp, sq): (usize, usize, usize, f64, f64, f64) = if s0 < 0.0 {
                (0, 1, 2, s0, s1, s2)
            } else if s1 < 0.0 {
                (1, 2, 0, s1, s2, s0)
            } else {
                (2, 0, 1, s2, s0, s1)
            };
            let (nxp, nyp, nzp) = (v[o + inn * 3] as f64, v[o + inn * 3 + 1] as f64, v[o + inn * 3 + 2] as f64);
            let (px, py, pz) = (v[o + ip * 3] as f64, v[o + ip * 3 + 1] as f64, v[o + ip * 3 + 2] as f64);
            let (qx, qy, qz) = (v[o + iq * 3] as f64, v[o + iq * 3 + 1] as f64, v[o + iq * 3 + 2] as f64);
            let t1 = sp / (sp - sn);
            let i1 = [px + (nxp - px) * t1, py + (nyp - py) * t1, pz + (nzp - pz) * t1];
            let t2 = sq / (sq - sn);
            let i2 = [qx + (nxp - qx) * t2, qy + (nyp - qy) * t2, qz + (nzp - qz) * t2];
            let fo = nf * 9;
            put(f, fo, [px, py, pz]);
            put(f, fo + 3, [qx, qy, qz]);
            put(f, fo + 6, i2);
            put(f, fo + 9, [px, py, pz]);
            put(f, fo + 12, i2);
            put(f, fo + 15, i1);
            nf += 2;
            let bo = nb * 9;
            put(b, bo, [nxp, nyp, nzp]);
            put(b, bo + 3, i1);
            put(b, bo + 6, i2);
            nb += 1;
        }
    }
    unsafe {
        *(stats as *mut u32).offset(0) = nf as u32;
        *(stats as *mut u32).offset(1) = nb as u32;
    }
    1
}

// One explicit-Euler debris step per rigid body: gravity, quadratic drag,
// ground bounce with tangential friction, angular damping.
//
//   st : f64[9 * n] -> per body [px,py,pz, vx,vy,vz, wx,wy,wz], updated in place
//   params: dt, gravity, quadratic drag coefficient, restitution, tangential
//           friction multiplier, ground plane height, angular damping per second
#[no_mangle]
pub extern "C" fn crash_step_debris(
    st: i32,
    n: i32,
    dt: f64,
    g: f64,
    drag: f64,
    restitution: f64,
    friction: f64,
    ground_y: f64,
    ang_damp: f64,
) -> i32 {
    if st == 0 || n < 0 {
        return 0;
    }
    let bodies = unsafe { std::slice::from_raw_parts_mut(st as *mut f64, (n as usize) * 9) };
    for i in 0..n as usize {
        let o = i * 9;
        let mut vx = bodies[o + 3];
        let mut vy = bodies[o + 4];
        let mut vz = bodies[o + 5];
        vy -= g * dt;
        let sp = (vx * vx + vy * vy + vz * vz).sqrt();
        let q = drag * sp * dt;
        vx -= q * vx;
        vy -= q * vy;
        vz -= q * vz;
        let mut px = bodies[o] + vx * dt;
        let mut py = bodies[o + 1] + vy * dt;
        let pz = bodies[o + 2] + vz * dt;
        if py < ground_y {
            py = ground_y;
            if vy < 0.0 {
                vy = -vy * restitution;
                vx *= friction;
                vz *= friction;
            }
        }
        let damp = 1.0 - ang_damp * dt;
        let dd = if damp < 0.0 { 0.0 } else { damp };
        bodies[o] = px;
        bodies[o + 1] = py;
        bodies[o + 2] = pz;
        bodies[o + 3] = vx;
        bodies[o + 4] = vy;
        bodies[o + 5] = vz;
        bodies[o + 6] *= dd;
        bodies[o + 7] *= dd;
        bodies[o + 8] *= dd;
    }
    1
}

#[no_mangle]
pub extern "C" fn crash_version() -> u32 {
    1
}
