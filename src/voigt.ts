// Faddeeva/Voigt function, after Bob Wells' humlik.for and humdev.for
// (http://web.archive.org/web/20100503005358/http://www.atm.ox.ac.uk/user/wells/voigt.html),
// via fityk's voigt.cpp (f2c translation modified by M. Wojdyr).
// Generated from voigt.cpp; computed in double precision (the C++ uses float),
// and the per-y caches are recomputed on each call.
/* eslint-disable */

///  Calculates the Faddeeva function and partial derivatives of the Voigt
///  function for y>=0. Returns [k (voigt), l (imaginary part), dk/dx, dk/dy]
export function humdev(x: number, y: number): [number, number, number, number] {
    let k = 0, l = 0, dkdx = 0, dkdy = 0;
    const c = [ 1.0117281,     -0.75197147,      0.012557727,
                                0.010022008,   -2.4206814e-4,    5.0084806e-7 ];
    const s = [ 1.393237,       0.23115241,     -0.15535147,
                                0.0062183662,   9.1908299e-5,   -6.2752596e-7 ];
    const t = [ 0.31424038,     0.94778839,      1.5976826,
                                2.2795071,      3.020637,        3.8897249 ];

    const rrtpi = 0.56418958; // 1/SQRT(pi)
    const drtpi = 0.5641895835477563; // 1/SQRT(pi)

    let a0 = 0;
    let b1 = 0;
    let c0 = 0;
    let c2 = 0;
    let d0 = 0;
    let d1 = 0;
    let d2 = 0;
    let e0 = 0;
    let e2 = 0;
    let e4 = 0;
    let f1 = 0;
    let f3 = 0;
    let f5 = 0;
    let g0 = 0;
    let g2 = 0;
    let g4 = 0;
    let g6 = 0;
    let h0 = 0;
    let h2 = 0;
    let h4 = 0;
    let h6 = 0;
    let p0 = 0;
    let p2 = 0;
    let p4 = 0;
    let p6 = 0;
    let p8 = 0;
    let q1 = 0;
    let q3 = 0;
    let q5 = 0;
    let q7 = 0;
    let r0 = 0;
    let r2 = 0;
    let w0 = 0;
    let w2 = 0;
    let w4 = 0;
    let z0 = 0;
    let z2 = 0;
    let z4 = 0;
    let z6 = 0;
    let z8 = 0;
    const mf: number[] = [0,0,0,0,0,0];
    const pf: number[] = [0,0,0,0,0,0];
    const mq: number[] = [0,0,0,0,0,0];
    const mt: number[] = [0,0,0,0,0,0];
    const pq: number[] = [0,0,0,0,0,0];
    const pt: number[] = [0,0,0,0,0,0];
    const xm: number[] = [0,0,0,0,0,0];
    const ym: number[] = [0,0,0,0,0,0];
    const xp: number[] = [0,0,0,0,0,0];
    const yp: number[] = [0,0,0,0,0,0];

    let old_y = -1.;

    let rgb = false;
    let rgc = false;
    let rgd = false;
    let yq = 0;
    let xlima = 0;
    let xlimb = 0;
    let xlimc = 0;
    let xlim4 = 0;

    if (y !== old_y) {
        old_y = y;
        rgb = true;
        rgc = true;
        rgd = true;
        yq = y * y;
        xlima = 146.7 - y;
        xlimb = 24. - y;
        xlimc = 7.4 - y;
        xlim4 = y * 18.1 + 1.65;
    }

    let abx = Math.abs(x);
    let xq = abx * abx;

    if (abx > xlima) {  //  Region A
        let d = 1. / (xq + yq);
        d1 = d * rrtpi;
        k = d1 * y;
        l = d1 * x;
        d1 *= d;
        dkdx = -d1 * (y + y) * x;
        dkdy = d1 * (xq - yq);
    }

    else if (abx > xlimb) { //  Region B
        if (rgb) {
            rgb = false;
            a0 = yq + .5;
            b1 = yq - .5;
            d0 = a0 * a0;
            d2 = b1 + b1;
            c0 = yq * (1. - d2) + 1.5;
            c2 = a0 + a0;
            r0 = yq * (.25 - yq * (yq + .5)) + .125;
            r2 = yq * (yq + 5.) + .25;
        }
        let d = 1. / (d0 + xq * (d2 + xq));
        d1 = d * rrtpi;
        k = d1 * (a0 + xq) * y;
        l = d1 * (b1 + xq) * x;
        d1 *= d;
        dkdx = d1 * x * y * (c0 - (c2 + xq) * (xq + xq));
        dkdy = d1 * (r0 - xq * (r2 - xq * (b1 + xq)));
    } else {

        if (abx > xlimc) {  // Region C
            if (rgc) {
                rgc = false;
                h0 = yq * (yq * (yq * (yq + 6.) + 10.5)
                        + 4.5) + .5625;
                h2 = yq * (yq * (yq * 4. + 6.) + 9.)
                        - 4.5;
                h4 = 10.5 - yq * (6. - yq * 6.);
                h6 = yq * 4. - 6.;
                w0 = yq * (yq * (yq * 7. + 27.5)
                        + 24.25) + 1.875;
                w2 = yq * (yq * 15. + 3.) + 5.25;
                w4 = yq * 9. - 4.5;
                f1 = yq * (yq * (yq + 4.5) + 5.25)
                    - 1.875;
                f3 = 8.25 - yq * (1. - yq * 3.);
                f5 = yq * 3. - 5.5;
                e0 = y * (yq * (yq * (yq + 5.5) + 8.25)
                        + 1.875);
                e2 = y * (yq * (yq * 3. + 1.) + 5.25);
                e4 = y * .75 * h6;
                g0 = y * (yq * (yq * (yq * 8. + 36.)
                            + 42.) + 9.);
                g2 = y * (yq * (yq * 24. + 24.) + 18.);
                g4 = y * (yq * 24. - 12.);
                g6 = y * 8.;
            }
            let u = e0 + xq * (e2 + xq * (e4 + xq * y));
            let d = 1. / (h0 + xq * (h2 + xq * (h4 + xq
                                                            * (h6 + xq))));
            k = d * rrtpi * u;
            l = d * rrtpi * x * (f1 + xq * (f3 + xq * (f5 + xq)));
            let dudy = w0 + xq * (w2 + xq * (w4 + xq));
            let dvdy = g0 + xq * (g2 + xq * (g4 + xq * g6));
            dkdy = d * rrtpi * (dudy - d * u * dvdy);
        }

        else if (abx < .85) {  // Region D
            if (rgd) {
                rgd = false;
                z0 = y * (y * (y * (y * (y * (y * (y * (y * (y *
                        (y + 13.3988) + 88.26741) + 369.1989) + 1074.409) + 2256.981) +
                        3447.629) + 3764.966) + 2802.87) + 1280.829) + 272.1014;
                z2 = y * (y * (y * (y * (y * (y * (y * (y * 5.
                        + 53.59518) + 266.2987)
                        + 793.4273) + 1549.675) + 2037.31)
                        + 1758.336) + 902.3066) + 211.678;
                z4 = y * (y * (y * (y * (y * (y * 10. + 80.39278)
                        + 269.2916) + 479.2576)
                        + 497.3014) + 308.1852) + 78.86585;
                z6 = y * (y * (y * (y * 10. + 53.59518)
                        + 92.75679) + 55.02933) + 22.03523;
                z8 = y * (y * 5. + 13.3988) + 1.49646;
                p0 = y * (y * (y * (y * (y * (y * (y * (y * (y *
                        .3183291 + 4.264678) + 27.93941) + 115.3772) + 328.2151) +
                        662.8097) + 946.897) + 919.4955) + 549.3954) + 153.5168;
                p2 = y * (y * (y * (y * (y * (y * (y * 1.2733163 + 12.79458) + 56.81652) +
                        139.4665) + 189.773) + 124.5975) - 1.322256) - 34.16955;
                p4 = y * (y * (y * (y * (y * 1.9099744 + 12.79568) + 29.81482) + 24.01655) + 10.46332) + 2.584042;
                p6 = y * (y * (y * 1.273316 + 4.266322)
                        + .9377051) - .07272979;
                p8 = y * .3183291 + 5.480304e-4;
                q1 = y * (y * (y * (y * (y * (y * (y * (y * .3183291 + 4.26413) + 27.6294)
                         + 111.0528) + 301.3208) + 557.5178) + 685.8378) + 508.2585) +
                        173.2355;
                q3 = y * (y * (y * (y * (y * (y * 1.273316 +
                        12.79239) + 55.8865) + 130.8905) + 160.4013) + 100.7375) +
                        18.97431;
                q5 = y * (y * (y * (y * 1.909974 + 12.79239) + 28.8848) + 19.83766)
                        + 7.985877;
                q7 = y * (y * 1.273316 + 4.26413)
                        + .6276985;
            }
            let u = (p0 + xq * (p2 + xq * (p4 + xq * (p6 + xq * p8))))
                                                        * 1.7724538;
            let d = 1. / (z0 + xq * (z2 + xq * (z4 + xq
                                                * (z6 + xq * (z8 + xq)))));
            k = d * u;
            l = d * 1.7724538 * x * (q1 + xq * (q3 +
                    xq * (q5 + xq * (q7 + xq * .3183291))));
            dkdy = 2 * (x * l
                                    + y * k - drtpi);
        }

        else {     // Use CPF12
            let ypy0 = y + 1.5;
            let ypy0q = ypy0 * ypy0;
            k = 0.;
            l = 0.;
            for (let j = 0; j <= 5; ++j) {
                mt[j] = x - t[j];
                mq[j] = mt[j] * mt[j];
                mf[j] = 1. / (mq[j] + ypy0q);
                xm[j] = mf[j] * mt[j];
                ym[j] = mf[j] * ypy0;
                pt[j] = x + t[j];
                pq[j] = pt[j] * pt[j];
                pf[j] = 1. / (pq[j] + ypy0q);
                xp[j] = pf[j] * pt[j];
                yp[j] = pf[j] * ypy0;
                l += c[j] * (xm[j] + xp[j]) + s[j] * (ym[j] - yp[j]);
            }
            if (abx <= xlim4) {  // Humlicek CPF12 Region I
                let yf1 = ypy0 + ypy0;
                let yf2 = ypy0q + ypy0q;
                dkdy = 0.;
                for (let j = 0; j <= 5; ++j) {
                    let mfq = mf[j] * mf[j];
                    let pfq = pf[j] * pf[j];
                    k += c[j] * (ym[j] + yp[j]) - s[j] * (xm[j] - xp[j]);
                    dkdy += c[j] * (mf[j] + pf[j] - yf2 * (mfq + pfq))
                               + s[j] * yf1 * (mt[j] * mfq - pt[j] * pfq);
                }
            } else {               //  Humlicek CPF12 Region II
                let yp2y0 = y + 3.;
                for (let j = 0; j <= 5; ++j) {
                    k += (c[j] * (mq[j] * mf[j] - ym[j] * 1.5)
                             + s[j] * yp2y0 * xm[j]) / (mq[j] + 2.25)
                          + (c[j] * (pq[j] * pf[j] - yp[j] * 1.5)
                            - s[j] * yp2y0 * xp[j]) / (pq[j] + 2.25);
                }
                k = y * k + Math.exp(-xq);
                dkdy = 2 * (x * l
                                  + y * k - drtpi);
            }
        }
        dkdx = 2 * (y * l
                                        - x * k);
    }
    return [k, l, dkdx, dkdy];
}

///  Calculates the Faddeeva function with relative error less than 10^(-4).
export function humlik(x: number, y: number): number
{

    const c = [ 1.0117281,     -0.75197147,      0.012557727,
                                0.010022008,   -2.4206814e-4,    5.0084806e-7 ];
    const s = [ 1.393237,       0.23115241,     -0.15535147,
                                0.0062183662,   9.1908299e-5,   -6.2752596e-7 ];
    const t = [ 0.31424038,     0.94778839,      1.5976826,
                                2.2795071,      3.020637,        3.8897249 ];

    const rrtpi = 0.56418958; // 1/SQRT(pi)

    let a0 = 0;
    let d0 = 0;
    let d2 = 0;
    let e0 = 0;
    let e2 = 0;
    let e4 = 0;
    let h0 = 0;
    let h2 = 0;
    let h4 = 0;
    let h6 = 0;
    let p0 = 0;
    let p2 = 0;
    let p4 = 0;
    let p6 = 0;
    let p8 = 0;
    let z0 = 0;
    let z2 = 0;
    let z4 = 0;
    let z6 = 0;
    let z8 = 0;
    const mf: number[] = [0,0,0,0,0,0];
    const pf: number[] = [0,0,0,0,0,0];
    const mq: number[] = [0,0,0,0,0,0];
    const pq: number[] = [0,0,0,0,0,0];
    const xm: number[] = [0,0,0,0,0,0];
    const ym: number[] = [0,0,0,0,0,0];
    const xp: number[] = [0,0,0,0,0,0];
    const yp: number[] = [0,0,0,0,0,0];
    let old_y = -1.;
    let rg1 = false;
    let rg2 = false;
    let rg3 = false;
    let xlim0 = 0;
    let xlim1 = 0;
    let xlim2 = 0;
    let xlim3 = 0;
    let xlim4 = 0;
    let yq = 0;
    let yrrtpi = 0;
    if (y !== old_y) {
        old_y = y;
        yq = y * y;
        yrrtpi = y * rrtpi;
        rg1 = true;
        rg2 = true;
        rg3 = true;
        if (y < 70.55) {
            xlim0 = Math.sqrt(y * (40. - y * 3.6) + 15100.);
            xlim1 = (y >= 8.425 ?  0. : Math.sqrt(164. - y * (y * 1.8 + 4.3)));
            xlim2 = 6.8 - y;
            xlim3 = y * 2.4;
            xlim4 = y * 18.1 + 1.65;
            if (y <= 1e-6)
                xlim2 = xlim1 = xlim0;
        }
    }

    let abx = Math.abs(x);
    let xq = abx * abx;

    if (abx >= xlim0 || y >= 70.55)         // Region 0 algorithm
        return yrrtpi / (xq + yq);

    else if (abx >= xlim1) {            //  Humlicek W4 Region 1
        if (rg1) {  // First point in Region 1
            rg1 = false;
            a0 = yq + 0.5;  //Region 1 y-dependents
            d0 = a0 * a0;
            d2 = yq + yq - 1.;
        }
        return rrtpi / (d0 + xq * (d2 + xq)) * y * (a0 + xq);
    }

    else if (abx > xlim2) {  // Humlicek W4 Region 2
        if (rg2) {  //First point in Region 2
            rg2 = false;
            // Region 2 y-dependents
            h0 = yq * (yq * (yq * (yq + 6.) + 10.5) + 4.5) + 0.5625;
            h2 = yq * (yq * (yq * 4. + 6.) + 9.) - 4.5;
            h4 = 10.5 - yq * (6. - yq * 6.);
            h6 = yq * 4. - 6.;
            e0 = yq * (yq * (yq + 5.5) + 8.25) + 1.875;
            e2 = yq * (yq * 3. + 1.) + 5.25;
            e4 = h6 * 0.75;
        }
        return rrtpi / (h0 + xq * (h2 + xq * (h4 + xq * (h6 + xq))))
                 * y * (e0 + xq * (e2 + xq * (e4 + xq)));
    }

    else if (abx < xlim3) { // Humlicek W4 Region 3
        if (rg3) {  // First point in Region 3
            rg3 = false;
            //Region 3 y-dependents
            z0 = y * (y * (y * (y * (y * (y * (y * (y * (y * (y
                    + 13.3988) + 88.26741) + 369.1989) + 1074.409)
                    + 2256.981) + 3447.629) + 3764.966) + 2802.87)
                    + 1280.829) + 272.1014;
            z2 = y * (y * (y * (y * (y * (y * (y * (y * 5.  + 53.59518)
                    + 266.2987) + 793.4273) + 1549.675) + 2037.31)
                    + 1758.336) + 902.3066) + 211.678;
            z4 = y * (y * (y * (y * (y * (y * 10. + 80.39278) + 269.2916)
                    + 479.2576) + 497.3014) + 308.1852) + 78.86585;
            z6 = y * (y * (y * (y * 10. + 53.59518) + 92.75679)
                    + 55.02933) + 22.03523;
            z8 = y * (y * 5. + 13.3988) + 1.49646;
            p0 = y * (y * (y * (y * (y * (y * (y * (y * (y * 0.3183291
                    + 4.264678) + 27.93941) + 115.3772) + 328.2151) +
                    662.8097) + 946.897) + 919.4955) + 549.3954)
                    + 153.5168;
            p2 = y * (y * (y * (y * (y * (y * (y * 1.2733163 + 12.79458)
                    + 56.81652) + 139.4665) + 189.773) + 124.5975)
                    - 1.322256) - 34.16955;
            p4 = y * (y * (y * (y * (y * 1.9099744 + 12.79568)
                    + 29.81482) + 24.01655) + 10.46332) + 2.584042;
            p6 = y * (y * (y * 1.273316 + 4.266322) + 0.9377051)
                    - 0.07272979;
            p8 = y * .3183291 + 5.480304e-4;
        }
        return 1.7724538 / (z0 + xq * (z2 + xq * (z4 + xq * (z6 +
                xq * (z8 + xq)))))
                  * (p0 + xq * (p2 + xq * (p4 + xq * (p6 + xq * p8))));
    }

    else {  //  Humlicek CPF12 algorithm
        let ypy0 = y + 1.5;
        let ypy0q = ypy0 * ypy0;
        for (let j = 0; j <= 5; ++j) {
            let d = x - t[j];
            mq[j] = d * d;
            mf[j] = 1. / (mq[j] + ypy0q);
            xm[j] = mf[j] * d;
            ym[j] = mf[j] * ypy0;
            d = x + t[j];
            pq[j] = d * d;
            pf[j] = 1. / (pq[j] + ypy0q);
            xp[j] = pf[j] * d;
            yp[j] = pf[j] * ypy0;
        }
        let k = 0;
        if (abx <= xlim4) // Humlicek CPF12 Region I
            for (let j = 0; j <= 5; ++j)
                k += c[j] * (ym[j]+yp[j]) - s[j] * (xm[j]-xp[j]);
        else {           // Humlicek CPF12 Region II
            let yf = y + 3.;
            for (let j = 0; j <= 5; ++j)
                k += (c[j] * (mq[j] * mf[j] - ym[j] * 1.5)
                         + s[j] * yf * xm[j]) / (mq[j] + 2.25)
                        + (c[j] * (pq[j] * pf[j] - yp[j] * 1.5)
                           - s[j] * yf * xp[j]) / (pq[j] + 2.25);
            k = y * k + Math.exp(-xq);
        }
        return k;
    }
}



export const humdev_dkdx = (x: number, y: number) => humdev(x, y)[2];
export const humdev_dkdy = (x: number, y: number) => humdev(x, y)[3];
