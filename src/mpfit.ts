// MPFIT: Levenberg-Marquardt least squares, a port of Craig Markwardt's C
// translation (mpfit.c 1.3, cmpfit) of MINPACK-1 by More', Garbow and Hillstrom
// (Argonne National Laboratory). See DISCLAIMER in the cmpfit distribution.
// Only user-computed (analytical) derivatives are supported here (side = 3 in
// mp_par), which is the only mode fityk uses; debug printing is left out.

export interface MpPar {
  fixed: boolean;
  limited: [boolean, boolean]; // low/upper limit present
  limits: [number, number];
}

export interface MpConfig {
  ftol: number;   // Relative chi-square convergence criterium Default: 1e-10
  xtol: number;   // Relative parameter convergence criterium  Default: 1e-10
  gtol: number;   // Orthogonality convergence criterium       Default: 1e-10
  stepfactor: number; // Initial step bound                    Default: 100.0
  covtol: number; // Range tolerance for covariance calculation Default: 1e-14
  maxiter: number; // Default: 200; MP_NO_ITER: only errors/covariances are estimated
  maxfev: number; // Maximum number of function evaluations, or 0 for no limit
  nprint: number; // Default: 1
  douserscale: number;
  nofinitecheck: number;
}

export interface MpResult {
  bestnorm: number; // Final chi^2
  orignorm: number; // Starting value of chi^2
  niter: number;
  nfev: number;
  status: number;
  npar: number;
  nfree: number;
  npegged: number;
  nfunc: number;
  xerror: number[] | null; // Final parameter uncertainties (1-sigma), if wanted
  covar: number[] | null;  // Final parameter covariance matrix, npar x npar, if wanted
}

/// user function: fills fvec (deviates) and, if dvec is given, dvec[j] for
/// every j with non-null dvec[j]. Returns a negative number to stop.
export type MpFunc = (m: number, n: number, x: number[], fvec: Float64Array,
                      dvec: (Float64Array | null)[] | null) => number;

export const MP_NO_ITER = -1;
export const MP_ERR_INPUT = 0, MP_ERR_NAN = -16, MP_ERR_FUNC = -17, MP_ERR_NPOINTS = -18,
  MP_ERR_NFREE = -19, MP_ERR_MEMORY = -20, MP_ERR_INITBOUNDS = -21, MP_ERR_BOUNDS = -22,
  MP_ERR_PARAM = -23, MP_ERR_DOF = -24;
export const MP_OK_CHI = 1, MP_OK_PAR = 2, MP_OK_BOTH = 3, MP_OK_DIR = 4, MP_MAXITER = 5,
  MP_FTOL = 6, MP_XTOL = 7, MP_GTOL = 8;

const MP_MACHEP0 = 2.2204460e-16;
const MP_DWARF = 2.2250739e-308;
const MP_GIANT = 1.7976931e+308;
const MP_RDWARF = Math.sqrt(MP_DWARF * 1.5) * 10;
const MP_RGIANT = Math.sqrt(MP_GIANT) * 0.1;

type Vec = Float64Array | number[];

/// euclidean norm of n elements of x starting at off, safe from overflow
function mp_enorm(n: number, x: Vec, off = 0): number {
  let s1 = 0, s2 = 0, s3 = 0, x1max = 0, x3max = 0;
  const agiant = MP_RGIANT / n;
  for (let i = 0; i < n; i++) {
    const xabs = Math.abs(x[off + i]);
    if (xabs > MP_RDWARF && xabs < agiant) { s2 += xabs * xabs; continue; } // intermediate
    if (xabs > MP_RDWARF) { // large components
      if (xabs > x1max) {
        const temp = x1max / xabs;
        s1 = 1 + s1 * temp * temp;
        x1max = xabs;
      } else {
        const temp = xabs / x1max;
        s1 += temp * temp;
      }
      continue;
    }
    if (xabs > x3max) { // small components
      const temp = x3max / xabs;
      s3 = 1 + s3 * temp * temp;
      x3max = xabs;
    } else if (xabs !== 0) {
      const temp = xabs / x3max;
      s3 += temp * temp;
    }
  }
  if (s1 !== 0) return x1max * Math.sqrt(s1 + (s2 / x1max) / x1max);
  if (s2 !== 0) {
    const temp = s2 >= x3max ? s2 * (1 + (x3max / s2) * (x3max * s3))
                             : x3max * ((s2 / x3max) + (x3max * s3));
    return Math.sqrt(temp);
  }
  return x3max * Math.sqrt(s3);
}

/// QR factorization with column pivoting (Householder transformations)
function mp_qrfac(m: number, n: number, a: Float64Array, ipvt: Int32Array,
                  rdiag: Float64Array, acnorm: Float64Array, wa: Float64Array): void {
  const p05 = 0.05;
  // compute the initial column norms and initialize several arrays.
  for (let j = 0; j < n; j++) {
    acnorm[j] = mp_enorm(m, a, m * j);
    rdiag[j] = acnorm[j];
    wa[j] = rdiag[j];
    ipvt[j] = j;
  }
  // reduce a to r with householder transformations.
  const minmn = Math.min(m, n);
  for (let j = 0; j < minmn; j++) {
    // bring the column of largest norm into the pivot position.
    let kmax = j;
    for (let k = j; k < n; k++) if (rdiag[k] > rdiag[kmax]) kmax = k;
    if (kmax !== j) {
      let ij = m * j, jj = m * kmax;
      for (let i = 0; i < m; i++, ij++, jj++) { const t = a[ij]; a[ij] = a[jj]; a[jj] = t; }
      rdiag[kmax] = rdiag[j];
      wa[kmax] = wa[j];
      const k = ipvt[j]; ipvt[j] = ipvt[kmax]; ipvt[kmax] = k;
    }
    // compute the householder transformation to reduce the
    // j-th column of a to a multiple of the j-th unit vector.
    const jj = j + m * j;
    let ajnorm = mp_enorm(m - j, a, jj);
    if (ajnorm !== 0) {
      if (a[jj] < 0) ajnorm = -ajnorm;
      for (let i = j, ij = jj; i < m; i++, ij++) a[ij] /= ajnorm;
      a[jj] += 1;
      // apply the transformation to the remaining columns and update the norms.
      for (let k = j + 1; k < n; k++) {
        let sum = 0;
        for (let i = j, ij = j + m * k, jx = jj; i < m; i++, ij++, jx++) sum += a[jx] * a[ij];
        let temp = sum / a[jj];
        for (let i = j, ij = j + m * k, jx = jj; i < m; i++, ij++, jx++) a[ij] -= temp * a[jx];
        if (rdiag[k] !== 0) {
          temp = a[j + m * k] / rdiag[k];
          temp = Math.max(0, 1 - temp * temp);
          rdiag[k] *= Math.sqrt(temp);
          temp = rdiag[k] / wa[k];
          if (p05 * temp * temp <= MP_MACHEP0) {
            rdiag[k] = mp_enorm(m - j - 1, a, j + 1 + m * k);
            wa[k] = rdiag[k];
          }
        }
      }
    }
    rdiag[j] = -ajnorm;
  }
}

/// solve a*x = b, d*x = 0 in the least squares sense, given the QR factorization
function mp_qrsolv(n: number, r: Float64Array, ldr: number, ipvt: Int32Array, diag: Float64Array,
                   qtb: Float64Array, x: Float64Array, sdiag: Float64Array, wa: Float64Array): void {
  const p25 = 0.25, p5 = 0.5;
  // copy r and (q transpose)*b to preserve input and initialize s.
  // in particular, save the diagonal elements of r in x.
  let kk = 0;
  for (let j = 0; j < n; j++) {
    for (let i = j, ij = kk, ik = kk; i < n; i++, ij++, ik += ldr) r[ij] = r[ik];
    x[j] = r[kk];
    wa[j] = qtb[j];
    kk += ldr + 1;
  }
  // eliminate the diagonal matrix d using a givens rotation.
  for (let j = 0; j < n; j++) {
    // prepare the row of d to be eliminated, locating the
    // diagonal element using p from the qr factorization.
    const l = ipvt[j];
    if (diag[l] !== 0) {
      for (let k = j; k < n; k++) sdiag[k] = 0;
      sdiag[j] = diag[l];
      // the transformations to eliminate the row of d modify only a single
      // element of (q transpose)*b beyond the first n, which is initially zero.
      let qtbpj = 0;
      for (let k = j; k < n; k++) {
        // determine a givens rotation which eliminates the
        // appropriate element in the current row of d.
        if (sdiag[k] === 0) continue;
        kk = k + ldr * k;
        let cosx: number, sinx: number;
        if (Math.abs(r[kk]) < Math.abs(sdiag[k])) {
          const cotan = r[kk] / sdiag[k];
          sinx = p5 / Math.sqrt(p25 + p25 * cotan * cotan);
          cosx = sinx * cotan;
        } else {
          const tanx = sdiag[k] / r[kk];
          cosx = p5 / Math.sqrt(p25 + p25 * tanx * tanx);
          sinx = cosx * tanx;
        }
        // compute the modified diagonal element of r and
        // the modified element of ((q transpose)*b,0).
        r[kk] = cosx * r[kk] + sinx * sdiag[k];
        const temp = cosx * wa[k] + sinx * qtbpj;
        qtbpj = -sinx * wa[k] + cosx * qtbpj;
        wa[k] = temp;
        // accumulate the tranformation in the row of s.
        for (let i = k + 1, ik = kk + 1; i < n; i++, ik++) {
          const t = cosx * r[ik] + sinx * sdiag[i];
          sdiag[i] = -sinx * r[ik] + cosx * sdiag[i];
          r[ik] = t;
        }
      }
    }
    // store the diagonal element of s and restore
    // the corresponding diagonal element of r.
    kk = j + ldr * j;
    sdiag[j] = r[kk];
    r[kk] = x[j];
  }
  // solve the triangular system for z. if the system is
  // singular, then obtain a least squares solution.
  let nsing = n;
  for (let j = 0; j < n; j++) {
    if (sdiag[j] === 0 && nsing === n) nsing = j;
    if (nsing < n) wa[j] = 0;
  }
  for (let k = 0; k < nsing; k++) {
    const j = nsing - k - 1;
    let sum = 0;
    for (let i = j + 1, ij = j + 1 + ldr * j; i < nsing; i++, ij++) sum += r[ij] * wa[i];
    wa[j] = (wa[j] - sum) / sdiag[j];
  }
  // permute the components of z back to components of x.
  for (let j = 0; j < n; j++) x[ipvt[j]] = wa[j];
}

/// determine the levenberg-marquardt parameter; returns the new par
function mp_lmpar(n: number, r: Float64Array, ldr: number, ipvt: Int32Array, ifree: Int32Array,
                  diag: Float64Array, qtb: Float64Array, delta: number, par: number,
                  x: Float64Array, sdiag: Float64Array, wa1: Float64Array, wa2: Float64Array): number {
  const p1 = 0.1, p001 = 0.001;
  // compute and store in x the gauss-newton direction. if the
  // jacobian is rank-deficient, obtain a least squares solution.
  let nsing = n;
  for (let j = 0, jj = 0; j < n; j++, jj += ldr + 1) {
    wa1[j] = qtb[j];
    if (r[jj] === 0 && nsing === n) nsing = j;
    if (nsing < n) wa1[j] = 0;
  }
  for (let k = 0; k < nsing; k++) {
    const j = nsing - k - 1;
    wa1[j] = wa1[j] / r[j + ldr * j];
    const temp = wa1[j];
    for (let i = 0, ij = ldr * j; i <= j - 1; i++, ij++) wa1[i] -= r[ij] * temp;
  }
  for (let j = 0; j < n; j++) x[ipvt[j]] = wa1[j];
  // initialize the iteration counter. evaluate the function at the
  // origin, and test for acceptance of the gauss-newton direction.
  let iter = 0;
  for (let j = 0; j < n; j++) wa2[j] = diag[ifree[j]] * x[j];
  let dxnorm = mp_enorm(n, wa2);
  let fp = dxnorm - delta;
  if (fp <= p1 * delta) return 0; // iter == 0
  // if the jacobian is not rank deficient, the newton step provides a lower
  // bound, parl, for the zero of the function. otherwise set this bound to zero.
  let parl = 0;
  if (nsing >= n) {
    for (let j = 0; j < n; j++) { const l = ipvt[j]; wa1[j] = diag[ifree[l]] * (wa2[l] / dxnorm); }
    for (let j = 0, jj = 0; j < n; j++, jj += ldr) {
      let sum = 0;
      for (let i = 0, ij = jj; i <= j - 1; i++, ij++) sum += r[ij] * wa1[i];
      wa1[j] = (wa1[j] - sum) / r[j + ldr * j];
    }
    const temp = mp_enorm(n, wa1);
    parl = ((fp / delta) / temp) / temp;
  }
  // calculate an upper bound, paru, for the zero of the function.
  for (let j = 0, jj = 0; j < n; j++, jj += ldr) {
    let sum = 0;
    for (let i = 0, ij = jj; i <= j; i++, ij++) sum += r[ij] * qtb[i];
    wa1[j] = sum / diag[ifree[ipvt[j]]];
  }
  const gnorm = mp_enorm(n, wa1);
  let paru = gnorm / delta;
  if (paru === 0) paru = MP_DWARF / Math.min(delta, p1);
  // if the input par lies outside of the interval (parl,paru),
  // set par to the closer endpoint.
  par = Math.max(par, parl);
  par = Math.min(par, paru);
  if (par === 0) par = gnorm / dxnorm;
  for (;;) {
    iter += 1;
    // evaluate the function at the current value of par.
    if (par === 0) par = Math.max(MP_DWARF, p001 * paru);
    let temp = Math.sqrt(par);
    for (let j = 0; j < n; j++) wa1[j] = temp * diag[ifree[j]];
    mp_qrsolv(n, r, ldr, ipvt, wa1, qtb, x, sdiag, wa2);
    for (let j = 0; j < n; j++) wa2[j] = diag[ifree[j]] * x[j];
    dxnorm = mp_enorm(n, wa2);
    temp = fp;
    fp = dxnorm - delta;
    // if the function is small enough, accept the current value of par. also
    // test for the exceptional cases where parl is zero or the number of
    // iterations has reached 10.
    if (Math.abs(fp) <= p1 * delta || (parl === 0 && fp <= temp && temp < 0) || iter === 10)
      return par;
    // compute the newton correction.
    for (let j = 0; j < n; j++) { const l = ipvt[j]; wa1[j] = diag[ifree[l]] * (wa2[l] / dxnorm); }
    for (let j = 0, jj = 0; j < n; j++, jj += ldr) {
      wa1[j] = wa1[j] / sdiag[j];
      const t = wa1[j];
      for (let i = j + 1, ij = j + 1 + jj; i < n; i++, ij++) wa1[i] -= r[ij] * t;
    }
    temp = mp_enorm(n, wa1);
    const parc = ((fp / delta) / temp) / temp;
    // depending on the sign of the function, update parl or paru.
    if (fp > 0) parl = Math.max(parl, par);
    if (fp < 0) paru = Math.min(paru, par);
    // compute an improved estimate for par.
    par = Math.max(parl, par + parc);
  }
}

/// covariance matrix from the R factor of the QR factorization
function mp_covar(n: number, r: Float64Array, ldr: number, ipvt: Int32Array, tol: number,
                  wa: Float64Array): void {
  // form the inverse of r in the full upper triangle of r.
  const tolr = tol * Math.abs(r[0]);
  let l = -1;
  for (let k = 0; k < n; k++) {
    const kk = k * ldr + k;
    if (Math.abs(r[kk]) <= tolr) break;
    r[kk] = 1 / r[kk];
    for (let j = 0; j < k; j++) {
      const kj = k * ldr + j;
      const temp = r[kk] * r[kj];
      r[kj] = 0;
      const k0 = k * ldr, j0 = j * ldr;
      for (let i = 0; i <= j; i++) r[k0 + i] += -temp * r[j0 + i];
    }
    l = k;
  }
  // Form the full upper triangle of the inverse of (r transpose)*r
  // in the full upper triangle of r
  for (let k = 0; k <= l; k++) {
    const k0 = k * ldr;
    for (let j = 0; j < k; j++) {
      const temp = r[k * ldr + j];
      const j0 = j * ldr;
      for (let i = 0; i <= j; i++) r[j0 + i] += temp * r[k0 + i];
    }
    const temp = r[k0 + k];
    for (let i = 0; i <= k; i++) r[k0 + i] *= temp;
  }
  // For the full lower triangle of the covariance matrix
  // in the strict lower triangle or and in wa
  for (let j = 0; j < n; j++) {
    const jj = ipvt[j];
    const sing = j > l;
    const j0 = j * ldr, jj0 = jj * ldr;
    for (let i = 0; i <= j; i++) {
      const ji = j0 + i;
      if (sing) r[ji] = 0;
      const ii = ipvt[i];
      if (ii > jj) r[jj0 + ii] = r[ji];
      if (ii < jj) r[ii * ldr + jj] = r[ji];
    }
    wa[jj] = r[j0 + j];
  }
  // Symmetrize the covariance matrix in r
  for (let j = 0; j < n; j++) {
    const j0 = j * ldr;
    for (let i = 0; i < j; i++) r[j0 + i] = r[i * ldr + j];
    r[j0 + j] = wa[j];
  }
}

/// Minimizes the sum of squares of m functions in npar variables. xall is
/// updated in place; returns the status code (also stored in result).
export function mpfit(funct: MpFunc, m: number, npar: number, xall: number[], pars: MpPar[],
                      config: Partial<MpConfig>, result: MpResult): number {
  const one = 1, p1 = 0.1, p5 = 0.5, p25 = 0.25, p75 = 0.75, p0001 = 1e-4, zero = 0;
  const conf: MpConfig = { ftol: 1e-10, xtol: 1e-10, gtol: 1e-10, stepfactor: 100, nprint: 1,
                           maxiter: 200, douserscale: 0, maxfev: 0, covtol: 1e-14, nofinitecheck: 0 };
  if ((config.ftol ?? 0) > 0) conf.ftol = config.ftol!;
  if ((config.xtol ?? 0) > 0) conf.xtol = config.xtol!;
  if ((config.gtol ?? 0) > 0) conf.gtol = config.gtol!;
  if ((config.stepfactor ?? 0) > 0) conf.stepfactor = config.stepfactor!;
  if ((config.nprint ?? 0) >= 0) conf.nprint = config.nprint ?? 0;
  if ((config.maxiter ?? 0) > 0) conf.maxiter = config.maxiter!;
  if (config.maxiter === MP_NO_ITER) conf.maxiter = 0;
  if ((config.douserscale ?? 0) !== 0) conf.douserscale = config.douserscale!;
  if ((config.covtol ?? 0) > 0) conf.covtol = config.covtol!;
  if ((config.nofinitecheck ?? 0) > 0) conf.nofinitecheck = config.nofinitecheck!;
  conf.maxfev = config.maxfev ?? 0;

  let info = MP_ERR_INPUT;
  let iflag = 0;
  let nfev = 0;
  if (m <= 0) return MP_ERR_NPOINTS;
  if (npar <= 0) return MP_ERR_NFREE;
  let fnorm = -1.0, fnorm1 = -1.0, xnorm = -1.0, delta = 0.0;

  // Finish up the free parameters
  const ifree_list: number[] = [];
  for (let i = 0; i < npar; i++) if (!pars[i].fixed) ifree_list.push(i);
  const nfree = ifree_list.length;
  const ifree = Int32Array.from(ifree_list);
  if (nfree === 0) return MP_ERR_NFREE;

  for (let i = 0; i < npar; i++) {
    const p = pars[i];
    if ((p.limited[0] && xall[i] < p.limits[0]) || (p.limited[1] && xall[i] > p.limits[1]))
      return MP_ERR_INITBOUNDS;
    if (!p.fixed && p.limited[0] && p.limited[1] && p.limits[0] >= p.limits[1]) return MP_ERR_BOUNDS;
  }
  let qanylim = false;
  const qllim: boolean[] = [], qulim: boolean[] = [], llim: number[] = [], ulim: number[] = [];
  for (let i = 0; i < nfree; i++) {
    const p = pars[ifree[i]];
    qllim.push(p.limited[0]); qulim.push(p.limited[1]);
    llim.push(p.limits[0]); ulim.push(p.limits[1]);
    if (p.limited[0] || p.limited[1]) qanylim = true;
  }
  // Sanity checking on input configuration
  if (conf.ftol <= 0 || conf.xtol <= 0 || conf.gtol <= 0 || conf.maxiter < 0 || conf.stepfactor <= 0)
    return MP_ERR_PARAM;
  // Ensure there are some degrees of freedom
  if (m < nfree) return MP_ERR_DOF;

  const fvec = new Float64Array(m);
  const qtf = new Float64Array(nfree);
  const x = new Float64Array(nfree);
  const xnew = xall.slice();
  const fjac = new Float64Array(m * nfree);
  const ldfjac = m;
  const diag = new Float64Array(npar);
  const wa1 = new Float64Array(npar), wa2 = new Float64Array(npar), wa3 = new Float64Array(npar);
  const wa4 = new Float64Array(m);
  const ipvt = new Int32Array(npar);
  const dvecptr: (Float64Array | null)[] = new Array(npar).fill(null);

  // Evaluate user function with initial parameter values
  iflag = funct(m, npar, xall, fvec, null);
  nfev += 1;
  if (iflag < 0) return info; // like the C: nothing is stored in result
  fnorm = mp_enorm(m, fvec);
  const orignorm = fnorm * fnorm;
  for (let i = 0; i < nfree; i++) x[i] = xall[ifree[i]];
  // Initialize Levelberg-Marquardt parameter and iteration counter
  let par = 0.0;
  let iter = 1;
  let gnorm = 0;

  outer: for (;;) {
    for (let i = 0; i < nfree; i++) xnew[ifree[i]] = x[i];
    // Calculate the jacobian matrix (user-computed derivatives)
    fjac.fill(0);
    for (let j = 0; j < npar; j++) dvecptr[j] = null;
    for (let j = 0; j < nfree; j++) dvecptr[ifree[j]] = fjac.subarray(j * m, (j + 1) * m);
    iflag = funct(m, npar, xnew, wa4, dvecptr);
    nfev += 1;
    if (iflag < 0) return info; // like the C (goto CLEANUP): result is not filled

    // Determine if any of the parameters are pegged at the limits
    if (qanylim) {
      for (let j = 0; j < nfree; j++) {
        const lpegged = qllim[j] && x[j] === llim[j];
        const upegged = qulim[j] && x[j] === ulim[j];
        let sum = 0;
        // If the parameter is pegged at a limit, compute the gradient direction
        if (lpegged || upegged)
          for (let i = 0, ij = j * ldfjac; i < m; i++, ij++) sum += fvec[i] * fjac[ij];
        // If pegged at lower/upper limit and gradient is toward negative/positive
        // then reset gradient to zero
        if ((lpegged && sum > 0) || (upegged && sum < 0))
          for (let i = 0, ij = j * ldfjac; i < m; i++, ij++) fjac[ij] = 0;
      }
    }
    // Compute the QR factorization of the jacobian
    mp_qrfac(m, nfree, fjac, ipvt, wa1, wa2, wa3);
    // on the first iteration and if mode is 1, scale according
    // to the norms of the columns of the initial jacobian.
    if (iter === 1) {
      if (conf.douserscale === 0)
        for (let j = 0; j < nfree; j++) diag[ifree[j]] = wa2[j] === zero ? one : wa2[j];
      // on the first iteration, calculate the norm of the scaled x
      // and initialize the step bound delta.
      for (let j = 0; j < nfree; j++) wa3[j] = diag[ifree[j]] * x[j];
      xnorm = mp_enorm(nfree, wa3);
      delta = conf.stepfactor * xnorm;
      if (delta === zero) delta = conf.stepfactor;
    }
    // form (q transpose)*fvec and store the first n components in qtf.
    for (let i = 0; i < m; i++) wa4[i] = fvec[i];
    for (let j = 0, jj = 0; j < nfree; j++, jj += m + 1) {
      const temp3 = fjac[jj];
      if (temp3 !== zero) {
        let sum = zero;
        for (let i = j, ij = jj; i < m; i++, ij++) sum += fjac[ij] * wa4[i];
        const temp = -sum / temp3;
        for (let i = j, ij = jj; i < m; i++, ij++) wa4[i] += fjac[ij] * temp;
      }
      fjac[jj] = wa1[j];
      qtf[j] = wa4[j];
    }
    // (From this point on, only the square matrix, consisting of the
    // triangle of R, is needed.)
    if (conf.nofinitecheck) {
      // Check for overflow. This should be a cheap test here since FJAC
      // has been reduced to a (small) square matrix, and the test is O(N^2).
      for (let j = 0, off = 0; j < nfree; j++, off += ldfjac)
        for (let i = 0; i < nfree; i++)
          if (!isFinite(fjac[off + i])) return MP_ERR_NAN;
    }
    // compute the norm of the scaled gradient.
    gnorm = zero;
    if (fnorm !== zero) {
      for (let j = 0, jj = 0; j < nfree; j++, jj += m) {
        const l = ipvt[j];
        if (wa2[l] !== zero) {
          let sum = zero;
          for (let i = 0, ij = jj; i <= j; i++, ij++) sum += fjac[ij] * (qtf[i] / fnorm);
          gnorm = Math.max(gnorm, Math.abs(sum / wa2[l]));
        }
      }
    }
    // test for convergence of the gradient norm.
    if (gnorm <= conf.gtol) info = MP_OK_DIR;
    if (info !== 0) break outer;
    if (conf.maxiter === 0) { info = MP_MAXITER; break outer; }
    // rescale if necessary.
    if (conf.douserscale === 0)
      for (let j = 0; j < nfree; j++) diag[ifree[j]] = Math.max(diag[ifree[j]], wa2[j]);

    // beginning of the inner loop.
    for (;;) {
      // determine the levenberg-marquardt parameter.
      par = mp_lmpar(nfree, fjac, ldfjac, ipvt, ifree, diag, qtf, delta, par, wa1, wa2, wa3, wa4);
      // store the direction p and x + p. calculate the norm of p.
      for (let j = 0; j < nfree; j++) wa1[j] = -wa1[j];
      let alpha = 1.0;
      if (!qanylim) {
        // No parameter limits, so just move to new position WA2
        for (let j = 0; j < nfree; j++) wa2[j] = x[j] + wa1[j];
      } else {
        // Respect the limits. If a step were to go out of bounds, then we
        // should take a step in the same direction but shorter distance.
        // The step should take us right to the limit in that case.
        for (let j = 0; j < nfree; j++) {
          const lpegged = qllim[j] && x[j] <= llim[j];
          const upegged = qulim[j] && x[j] >= ulim[j];
          const dwa1 = Math.abs(wa1[j]) > MP_MACHEP0;
          if (lpegged && wa1[j] < 0) wa1[j] = 0;
          if (upegged && wa1[j] > 0) wa1[j] = 0;
          if (dwa1 && qllim[j] && (x[j] + wa1[j]) < llim[j])
            alpha = Math.min(alpha, (llim[j] - x[j]) / wa1[j]);
          if (dwa1 && qulim[j] && (x[j] + wa1[j]) > ulim[j])
            alpha = Math.min(alpha, (ulim[j] - x[j]) / wa1[j]);
        }
        // Scale the resulting vector, advance to the next position
        for (let j = 0; j < nfree; j++) {
          wa1[j] = wa1[j] * alpha;
          wa2[j] = x[j] + wa1[j];
          // Adjust the output values. If the step put us exactly
          // on a boundary, make sure it is exact.
          const sgnu = ulim[j] >= 0 ? 1 : -1;
          const sgnl = llim[j] >= 0 ? 1 : -1;
          const ulim1 = ulim[j] * (1 - sgnu * MP_MACHEP0) - (ulim[j] === 0 ? MP_MACHEP0 : 0);
          const llim1 = llim[j] * (1 + sgnl * MP_MACHEP0) + (llim[j] === 0 ? MP_MACHEP0 : 0);
          if (qulim[j] && wa2[j] >= ulim1) wa2[j] = ulim[j];
          if (qllim[j] && wa2[j] <= llim1) wa2[j] = llim[j];
        }
      }
      for (let j = 0; j < nfree; j++) wa3[j] = diag[ifree[j]] * wa1[j];
      const pnorm = mp_enorm(nfree, wa3);
      // on the first iteration, adjust the initial step bound.
      if (iter === 1) delta = Math.min(delta, pnorm);
      // evaluate the function at x + p and calculate its norm.
      for (let i = 0; i < nfree; i++) xnew[ifree[i]] = wa2[i];
      iflag = funct(m, npar, xnew, wa4, null);
      nfev += 1;
      if (iflag < 0) break outer;
      fnorm1 = mp_enorm(m, wa4);
      // compute the scaled actual reduction.
      let actred = -one;
      if (p1 * fnorm1 < fnorm) {
        const temp = fnorm1 / fnorm;
        actred = one - temp * temp;
      }
      // compute the scaled predicted reduction and the scaled directional derivative.
      for (let j = 0, jj = 0; j < nfree; j++, jj += m) {
        wa3[j] = zero;
        const temp = wa1[ipvt[j]];
        for (let i = 0, ij = jj; i <= j; i++, ij++) wa3[i] += fjac[ij] * temp;
      }
      // Remember, alpha is the fraction of the full LM step actually taken
      const temp1 = mp_enorm(nfree, wa3) * alpha / fnorm;
      const temp2 = (Math.sqrt(alpha * par) * pnorm) / fnorm;
      const prered = temp1 * temp1 + (temp2 * temp2) / p5;
      const dirder = -(temp1 * temp1 + temp2 * temp2);
      // compute the ratio of the actual to the predicted reduction.
      const ratio = prered !== zero ? actred / prered : zero;
      // update the step bound.
      if (ratio <= p25) {
        let temp = actred >= zero ? p5 : p5 * dirder / (dirder + p5 * actred);
        if (p1 * fnorm1 >= fnorm || temp < p1) temp = p1;
        delta = temp * Math.min(delta, pnorm / p1);
        par = par / temp;
      } else if (par === zero || ratio >= p75) {
        delta = pnorm / p5;
        par = p5 * par;
      }
      // test for successful iteration.
      if (ratio >= p0001) {
        // successful iteration. update x, fvec, and their norms.
        for (let j = 0; j < nfree; j++) {
          x[j] = wa2[j];
          wa2[j] = diag[ifree[j]] * x[j];
        }
        for (let i = 0; i < m; i++) fvec[i] = wa4[i];
        xnorm = mp_enorm(nfree, wa2);
        fnorm = fnorm1;
        iter += 1;
      }
      // tests for convergence.
      const small = Math.abs(actred) <= conf.ftol && prered <= conf.ftol && p5 * ratio <= one;
      if (small) info = MP_OK_CHI;
      if (delta <= conf.xtol * xnorm) info = MP_OK_PAR;
      if (small && info === 2) info = MP_OK_BOTH;
      if (info !== 0) break outer;
      // tests for termination and stringent tolerances.
      if (conf.maxfev > 0 && nfev >= conf.maxfev) info = MP_MAXITER; // Too many function evaluations
      if (iter >= conf.maxiter) info = MP_MAXITER;                   // Too many iterations
      if (Math.abs(actred) <= MP_MACHEP0 && prered <= MP_MACHEP0 && p5 * ratio <= one) info = MP_FTOL;
      if (delta <= MP_MACHEP0 * xnorm) info = MP_XTOL;
      if (gnorm <= MP_MACHEP0) info = MP_GTOL;
      if (info !== 0) break outer;
      // end of the inner loop. repeat if iteration unsuccessful.
      if (ratio >= p0001) break;
    }
    // end of the outer loop.
  }

  // termination, either normal or user imposed.
  if (iflag < 0) info = iflag;
  iflag = 0;
  for (let i = 0; i < nfree; i++) xall[ifree[i]] = x[i];
  if (conf.nprint > 0 && info > 0) {
    iflag = funct(m, npar, xall, fvec, null);
    nfev += 1;
  }
  // Compute number of pegged parameters
  let npegged = 0;
  for (let i = 0; i < npar; i++) {
    const p = pars[i];
    if ((p.limited[0] && p.limits[0] === xall[i]) || (p.limited[1] && p.limits[1] === xall[i])) npegged++;
  }
  // Compute and return the covariance matrix and/or parameter errors
  if (result.covar || result.xerror) {
    mp_covar(nfree, fjac, ldfjac, ipvt, conf.covtol, wa2);
    if (result.covar) {
      result.covar.fill(0);
      for (let j = 0; j < nfree; j++)
        for (let i = 0; i < nfree; i++)
          result.covar[ifree[j] * npar + ifree[i]] = fjac[j * ldfjac + i];
    }
    if (result.xerror) {
      result.xerror.fill(0);
      for (let j = 0; j < nfree; j++) {
        const cc = fjac[j * ldfjac + j];
        if (cc > 0) result.xerror[ifree[j]] = Math.sqrt(cc);
      }
    }
  }
  result.bestnorm = Math.max(fnorm, fnorm1);
  result.bestnorm *= result.bestnorm;
  result.orignorm = orignorm;
  result.status = info;
  result.niter = iter;
  result.nfev = nfev;
  result.npar = npar;
  result.nfree = nfree;
  result.npegged = npegged;
  result.nfunc = m;
  return info;
}
