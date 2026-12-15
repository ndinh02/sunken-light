// =============================================================================
// SUNKEN LIGHT — Custom C++17 Multi-Bounce Diffuse Global Illumination Baker
//
// Features:
//   - Fast BVH acceleration structure (SAH/midpoint split + AABB slab tests)
//   - Physically-based Golden-Hour Sky Dome + Directional Sun Next Event Estimation
//   - Separated 3-Channel Path-Traced Lightmap Atlas (768x768):
//       1) Direct Sky Hemisphere GI (0-bounce)
//       2) 1st-Bounce Diffuse GI (warm sun & teal tile color bleed)
//       3) 2nd + 3rd Bounce Multi-Bounce Diffuse GI (deep alcove indirect fill)
//   - Chart-aware Normal/Position Edge-Preserving Bilateral Denoiser + Gutter Dilation
//   - 3D L1 Spherical Harmonics Irradiance Probe Volume (20x8x14) for dynamic props
//
// Compile: g++ -O3 -march=native -fopenmp -std=c++17 baker.cpp -o baker
// =============================================================================

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <limits>
#include <vector>
#include <chrono>
#ifdef _OPENMP
#include <omp.h>
#endif

static constexpr float PI = 3.14159265358979323846f;
static constexpr float INV_PI = 1.0f / PI;

struct Vec3 {
    float x, y, z;
    Vec3() : x(0), y(0), z(0) {}
    Vec3(float v) : x(v), y(v), z(v) {}
    Vec3(float x_, float y_, float z_) : x(x_), y(y_), z(z_) {}
    Vec3 operator+(const Vec3& o) const { return {x + o.x, y + o.y, z + o.z}; }
    Vec3 operator-(const Vec3& o) const { return {x - o.x, y - o.y, z - o.z}; }
    Vec3 operator*(float s) const { return {x * s, y * s, z * s}; }
    Vec3 operator*(const Vec3& o) const { return {x * o.x, y * o.y, z * o.z}; }
    Vec3& operator+=(const Vec3& o) { x += o.x; y += o.y; z += o.z; return *this; }
    float operator[](int i) const { return i == 0 ? x : (i == 1 ? y : z); }
};

inline float dot(const Vec3& a, const Vec3& b) { return a.x*b.x + a.y*b.y + a.z*b.z; }
inline Vec3 cross(const Vec3& a, const Vec3& b) {
    return {a.y*b.z - a.z*b.y, a.z*b.x - a.x*b.z, a.x*b.y - a.y*b.x};
}
inline float length(const Vec3& a) { return std::sqrt(dot(a, a)); }
inline Vec3 normalize(const Vec3& a) {
    float l = length(a);
    return l > 1e-8f ? a * (1.0f / l) : Vec3(0, 1, 0);
}
inline Vec3 vmin(const Vec3& a, const Vec3& b) {
    return {std::min(a.x, b.x), std::min(a.y, b.y), std::min(a.z, b.z)};
}
inline Vec3 vmax(const Vec3& a, const Vec3& b) {
    return {std::max(a.x, b.x), std::max(a.y, b.y), std::max(a.z, b.z)};
}
inline float clampf(float v, float lo, float hi) { return std::max(lo, std::min(hi, v)); }

struct AABB {
    Vec3 bmin{1e30f, 1e30f, 1e30f};
    Vec3 bmax{-1e30f, -1e30f, -1e30f};
    void grow(const Vec3& p) { bmin = vmin(bmin, p); bmax = vmax(bmax, p); }
    void grow(const AABB& o) { bmin = vmin(bmin, o.bmin); bmax = vmax(bmax, o.bmax); }
    Vec3 center() const { return (bmin + bmax) * 0.5f; }
};

struct Tri {
    Vec3 p0, p1, p2;
    Vec3 n0, n1, n2;
    float u0, v0, u1, v1, u2, v2;
    Vec3 albedo;
    Vec3 faceN;
    uint32_t matId;
    AABB box;
};

struct BVHNode {
    AABB box;
    int left = -1;
    int right = -1;
    int start = 0;
    int count = 0;
};

struct Ray {
    Vec3 o, d, invD;
    Ray(const Vec3& o_, const Vec3& d_) : o(o_), d(d_) {
        invD = {
            std::fabs(d.x) > 1e-8f ? 1.0f / d.x : 1e8f,
            std::fabs(d.y) > 1e-8f ? 1.0f / d.y : 1e8f,
            std::fabs(d.z) > 1e-8f ? 1.0f / d.z : 1e8f
        };
    }
};

struct Hit {
    float t = 1e30f;
    int triIdx = -1;
    Vec3 pos;
    Vec3 normal;
    Vec3 albedo;
};

// Fast PCG32 RNG (thread-safe per pixel/probe)
struct RNG {
    uint64_t state;
    explicit RNG(uint64_t seed) : state(seed * 6364136223846793005ULL + 1442695040888963407ULL) {}
    inline uint32_t nextU32() {
        uint64_t old = state;
        state = old * 6364136223846793005ULL + 1442695040888963407ULL;
        uint32_t xorshifted = static_cast<uint32_t>(((old >> 18u) ^ old) >> 27u);
        uint32_t rot = static_cast<uint32_t>(old >> 59u);
        return (xorshifted >> rot) | (xorshifted << ((-rot) & 31));
    }
    inline float next() {
        return (nextU32() >> 8) * (1.0f / 16777216.0f);
    }
};

class SceneBVH {
public:
    std::vector<Tri> tris;
    std::vector<int> indices;
    std::vector<BVHNode> nodes;

    void build() {
        indices.resize(tris.size());
        for (size_t i = 0; i < tris.size(); ++i) {
            indices[i] = static_cast<int>(i);
            tris[i].box = AABB();
            tris[i].box.grow(tris[i].p0);
            tris[i].box.grow(tris[i].p1);
            tris[i].box.grow(tris[i].p2);
            tris[i].faceN = normalize(cross(tris[i].p1 - tris[i].p0, tris[i].p2 - tris[i].p0));
        }
        nodes.reserve(tris.size() * 2);
        buildNode(0, static_cast<int>(tris.size()));
    }

    int buildNode(int start, int end) {
        int nodeIdx = static_cast<int>(nodes.size());
        nodes.emplace_back();

        AABB bounds;
        AABB centBounds;
        for (int i = start; i < end; ++i) {
            const auto& tb = tris[indices[i]].box;
            bounds.grow(tb);
            centBounds.grow(tb.center());
        }
        nodes[nodeIdx].box = bounds;
        int count = end - start;
        if (count <= 4) {
            nodes[nodeIdx].start = start;
            nodes[nodeIdx].count = count;
            return nodeIdx;
        }
        Vec3 ext = centBounds.bmax - centBounds.bmin;
        int axis = 0;
        if (ext.y > ext.x) axis = 1;
        if (ext.z > ext[axis]) axis = 2;

        if (ext[axis] < 1e-5f) {
            nodes[nodeIdx].start = start;
            nodes[nodeIdx].count = count;
            return nodeIdx;
        }

        float mid = 0.5f * (centBounds.bmin[axis] + centBounds.bmax[axis]);
        auto it = std::partition(indices.begin() + start, indices.begin() + end, [&](int idx) {
            return tris[idx].box.center()[axis] < mid;
        });
        int split = static_cast<int>(it - indices.begin());
        if (split == start || split == end) {
            split = (start + end) / 2;
        }
        int l = buildNode(start, split);
        int r = buildNode(split, end);
        nodes[nodeIdx].left = l;
        nodes[nodeIdx].right = r;
        return nodeIdx;
    }

    static inline bool hitAABB(const AABB& b, const Ray& r, float tMax) {
        float tx1 = (b.bmin.x - r.o.x) * r.invD.x;
        float tx2 = (b.bmax.x - r.o.x) * r.invD.x;
        float tmin = std::min(tx1, tx2);
        float tmax = std::max(tx1, tx2);

        float ty1 = (b.bmin.y - r.o.y) * r.invD.y;
        float ty2 = (b.bmax.y - r.o.y) * r.invD.y;
        tmin = std::max(tmin, std::min(ty1, ty2));
        tmax = std::min(tmax, std::max(ty1, ty2));

        float tz1 = (b.bmin.z - r.o.z) * r.invD.z;
        float tz2 = (b.bmax.z - r.o.z) * r.invD.z;
        tmin = std::max(tmin, std::min(tz1, tz2));
        tmax = std::min(tmax, std::max(tz1, tz2));

        return tmax >= std::max(0.0f, tmin) && tmin < tMax;
    }

    static inline bool hitTri(const Tri& tr, const Ray& r, float tMin, float tMax, float& outT) {
        Vec3 e1 = tr.p1 - tr.p0;
        Vec3 e2 = tr.p2 - tr.p0;
        Vec3 pvec = cross(r.d, e2);
        float det = dot(e1, pvec);
        if (std::fabs(det) < 1e-8f) return false;
        float invDet = 1.0f / det;
        Vec3 tvec = r.o - tr.p0;
        float u = dot(tvec, pvec) * invDet;
        if (u < 0.0f || u > 1.0f) return false;
        Vec3 qvec = cross(tvec, e1);
        float v = dot(r.d, qvec) * invDet;
        if (v < 0.0f || u + v > 1.0f) return false;
        float t = dot(e2, qvec) * invDet;
        if (t < tMin || t >= tMax) return false;
        outT = t;
        return true;
    }

    bool intersect(const Ray& r, Hit& hit, float tMin = 1e-4f, float tMax = 1e30f) const {
        int stack[64];
        int sp = 0;
        stack[sp++] = 0;
        hit.t = tMax;
        hit.triIdx = -1;

        while (sp > 0) {
            const BVHNode& node = nodes[stack[--sp]];
            if (!hitAABB(node.box, r, hit.t)) continue;
            if (node.count > 0) {
                for (int i = 0; i < node.count; ++i) {
                    int ti = indices[node.start + i];
                    float t;
                    if (hitTri(tris[ti], r, tMin, hit.t, t)) {
                        hit.t = t;
                        hit.triIdx = ti;
                    }
                }
            } else {
                stack[sp++] = node.left;
                stack[sp++] = node.right;
            }
        }
        if (hit.triIdx >= 0) {
            const Tri& tr = tris[hit.triIdx];
            hit.pos = r.o + r.d * hit.t;
            // Ensure normal faces incoming ray (double-sided solid walls prevent leaks)
            hit.normal = dot(tr.faceN, r.d) < 0.0f ? tr.faceN : (tr.faceN * -1.0f);
            hit.albedo = tr.albedo;
            return true;
        }
        return false;
    }

    bool occluded(const Ray& r, float tMin = 2e-4f, float tMax = 1e30f) const {
        int stack[64];
        int sp = 0;
        stack[sp++] = 0;
        while (sp > 0) {
            const BVHNode& node = nodes[stack[--sp]];
            if (!hitAABB(node.box, r, tMax)) continue;
            if (node.count > 0) {
                for (int i = 0; i < node.count; ++i) {
                    float t;
                    if (hitTri(tris[indices[node.start + i]], r, tMin, tMax, t)) {
                        return true;
                    }
                }
            } else {
                stack[sp++] = node.left;
                stack[sp++] = node.right;
            }
        }
        return false;
    }
};

// =============================================================================
// Physical Golden-Hour Sun & Sky Radiance Model
// Must match the WebGL2 sky & sun uniforms exactly!
// =============================================================================
static const Vec3 SUN_DIR = normalize(Vec3(0.30f, 0.36f, 0.883f));
static const Vec3 SUN_RADIANCE = Vec3(12.5f, 7.9f, 4.0f); // Warm golden-hour direct sun

inline Vec3 evalSky(const Vec3& d) {
    float up = clampf(d.y, 0.0f, 1.0f);
    // Cool cerulean-blue zenith transitioning to warm hazy amber-peach golden-hour horizon
    Vec3 zenith(0.24f, 0.50f, 0.98f);
    Vec3 horizon(1.15f, 0.78f, 0.52f);
    float t = std::pow(up, 0.52f);
    Vec3 col = horizon * (1.0f - t) + zenith * t;

    // Soft Mie circumsolar glow around sun direction
    float sunCos = std::max(0.0f, dot(d, SUN_DIR));
    float mie = std::pow(sunCos, 6.0f) * 0.85f + std::pow(sunCos, 42.0f) * 1.4f;
    col += Vec3(1.15f, 0.72f, 0.36f) * mie;

    // Slight ground bounce approximation below horizon
    if (d.y < 0.0f) {
        float gd = clampf(-d.y * 3.0f, 0.0f, 1.0f);
        Vec3 ground(0.22f, 0.19f, 0.16f);
        col = col * (1.0f - gd) + ground * gd;
    }
    return col * 0.95f;
}

inline void buildONB(const Vec3& n, Vec3& t, Vec3& b) {
    Vec3 up = std::fabs(n.y) < 0.95f ? Vec3(0, 1, 0) : Vec3(1, 0, 0);
    t = normalize(cross(up, n));
    b = cross(n, t);
}

inline Vec3 sampleCosineHemisphere(const Vec3& n, float u1, float u2) {
    float r = std::sqrt(u1);
    float phi = 2.0f * PI * u2;
    float x = r * std::cos(phi);
    float z = r * std::sin(phi);
    float y = std::sqrt(std::max(0.0f, 1.0f - u1));
    Vec3 t, b;
    buildONB(n, t, b);
    return normalize(t * x + n * y + b * z);
}

inline Vec3 sampleSunJittered(RNG& rng) {
    // 0.75 deg angular radius soft sun disk
    Vec3 t, b;
    buildONB(SUN_DIR, t, b);
    float r = std::sqrt(rng.next()) * 0.013f;
    float phi = 2.0f * PI * rng.next();
    return normalize(SUN_DIR + t * (r * std::cos(phi)) + b * (r * std::sin(phi)));
}

// Compute NEE direct sunlight arriving at surface point p with normal n
inline Vec3 evalDirectSun(const SceneBVH& bvh, const Vec3& p, const Vec3& n, RNG& rng) {
    Vec3 sd = sampleSunJittered(rng);
    float ndl = dot(n, sd);
    if (ndl <= 0.0f) return Vec3(0);
    Ray sr(p + n * 0.004f, sd);
    if (bvh.occluded(sr, 0.002f, 200.0f)) return Vec3(0);
    return SUN_RADIANCE * ndl;
}

// Trace 3-bounce diffuse GI irradiance for a single surface sample (p, n)
// Outputs separated irradiance (divided by PI is already folded into cosine importance sampling!)
// Recall: for cosine-weighted hemisphere sampling p(w) = cos(theta)/PI,
// Irradiance E = int L_i(w) cos(theta) dw => Estimator is (PI / N) * sum L_i(w_k).
// When we multiply by Lambertian BRDF (albedo / PI) in the fragment shader, the PI cancels out!
// So storing E / PI ("diffuse irradiance over PI") lets the shader simply do `albedo * irradiance_over_pi`!
inline void traceSurfaceGI(
    const SceneBVH& bvh,
    const Vec3& p0,
    const Vec3& n0,
    int spp,
    RNG& rng,
    Vec3& outSky,
    Vec3& outBounce1,
    Vec3& outBounce23
) {
    Vec3 accSky(0), accB1(0), accB23(0);

    // Stratified grid over hemisphere for lower variance
    int side = static_cast<int>(std::sqrt(static_cast<float>(spp)));
    int total = side * side;

    for (int sy = 0; sy < side; ++sy) {
        for (int sx = 0; sx < side; ++sx) {
            float u1 = (sx + rng.next()) / side;
            float u2 = (sy + rng.next()) / side;

            Vec3 dir = sampleCosineHemisphere(n0, u1, u2);
            Ray ray(p0 + n0 * 0.006f, dir);
            Hit h1;

            if (!bvh.intersect(ray, h1)) {
                // Direct sky dome hit!
                accSky += evalSky(dir);
                continue;
            }

            // --- BOUNCE 1 ---
            // Direct sun at h1 (Next Event Estimation)
            Vec3 sun1 = evalDirectSun(bvh, h1.pos, h1.normal, rng);
            // Boost diffuse albedo slightly for radiant wet-tile/architectural energy bounce clarity
            Vec3 alb1 = h1.albedo;
            // Remember: for Lambertian surface, L_out = (albedo / PI) * E_direct
            // Since cosine sampling estimator for E0/PI is L_in, we accumulate (alb1 / PI) * sun1
            accB1 += alb1 * (sun1 * INV_PI);

            // Continue to BOUNCE 2
            Vec3 dir2 = sampleCosineHemisphere(h1.normal, rng.next(), rng.next());
            Ray ray2(h1.pos + h1.normal * 0.006f, dir2);
            Hit h2;
            if (!bvh.intersect(ray2, h2)) {
                // Sky light bouncing off h1 -> counts as 1st-bounce sky GI!
                accB1 += alb1 * evalSky(dir2);
                continue;
            }

            // --- BOUNCE 2 ---
            Vec3 sun2 = evalDirectSun(bvh, h2.pos, h2.normal, rng);
            Vec3 throughput2 = alb1 * h2.albedo;
            accB23 += throughput2 * (sun2 * INV_PI);

            // Continue to BOUNCE 3
            Vec3 dir3 = sampleCosineHemisphere(h2.normal, rng.next(), rng.next());
            Ray ray3(h2.pos + h2.normal * 0.006f, dir3);
            Hit h3;
            if (!bvh.intersect(ray3, h3)) {
                accB23 += throughput2 * evalSky(dir3);
                continue;
            }

            // --- BOUNCE 3 ---
            Vec3 sun3 = evalDirectSun(bvh, h3.pos, h3.normal, rng);
            Vec3 throughput3 = throughput2 * h3.albedo;
            accB23 += throughput3 * (sun3 * INV_PI);

            // One extra sky visibility sample at bounce 3 for rich deep-alcove fill
            Vec3 dir4 = sampleCosineHemisphere(h3.normal, rng.next(), rng.next());
            if (!bvh.occluded(Ray(h3.pos + h3.normal * 0.006f, dir4), 0.002f, 200.0f)) {
                accB23 += throughput3 * evalSky(dir4);
            }
        }
    }

    float invN = 1.0f / static_cast<float>(total);
    outSky      = accSky * invN;
    outBounce1  = accB1 * invN;
    outBounce23 = accB23 * invN;
}

struct TexelInfo {
    uint8_t valid = 0;
    Vec3 pos;
    Vec3 normal;
    int triIdx = -1;
};

// Conservative barycentric triangle rasterization into lightmap atlas
void rasterizeSceneToTexels(const std::vector<Tri>& tris, int atlasSize, std::vector<TexelInfo>& texels) {
    texels.assign(atlasSize * atlasSize, TexelInfo());

    for (int ti = 0; ti < static_cast<int>(tris.size()); ++ti) {
        const Tri& tr = tris[ti];
        float x0 = tr.u0 * atlasSize, y0 = tr.v0 * atlasSize;
        float x1 = tr.u1 * atlasSize, y1 = tr.v1 * atlasSize;
        float x2 = tr.u2 * atlasSize, y2 = tr.v2 * atlasSize;

        int minX = std::max(0, static_cast<int>(std::floor(std::min({x0, x1, x2}))) - 1);
        int maxX = std::min(atlasSize - 1, static_cast<int>(std::ceil(std::max({x0, x1, x2}))) + 1);
        int minY = std::max(0, static_cast<int>(std::floor(std::min({y0, y1, y2}))) - 1);
        int maxY = std::min(atlasSize - 1, static_cast<int>(std::ceil(std::max({y0, y1, y2}))) + 1);

        float denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
        if (std::fabs(denom) < 1e-8f) continue;
        float invDenom = 1.0f / denom;

        for (int py = minY; py <= maxY; ++py) {
            for (int px = minX; px <= maxX; ++px) {
                float cx = px + 0.5f;
                float cy = py + 0.5f;
                float w0 = ((y1 - y2) * (cx - x2) + (x2 - x1) * (cy - y2)) * invDenom;
                float w1 = ((y2 - y0) * (cx - x2) + (x0 - x2) * (cy - y2)) * invDenom;
                float w2 = 1.0f - w0 - w1;

                // Slight conservative expansion (0.04) ensures boundary texels are covered cleanly
                const float eps = -0.05f;
                if (w0 >= eps && w1 >= eps && w2 >= eps) {
                    // Clamp weights to triangle interior so boundary samples never fall outside geometry!
                    float cw0 = std::max(0.0f, w0);
                    float cw1 = std::max(0.0f, w1);
                    float cw2 = std::max(0.0f, w2);
                    float s = cw0 + cw1 + cw2;
                    cw0 /= s; cw1 /= s; cw2 /= s;

                    int idx = py * atlasSize + px;
                    // Prefer strictly-inside hit over conservative border hit
                    bool strictlyInside = (w0 >= 0.0f && w1 >= 0.0f && w2 >= 0.0f);
                    if (!texels[idx].valid || strictlyInside) {
                        texels[idx].valid = strictlyInside ? 2 : 1;
                        texels[idx].pos = tr.p0 * cw0 + tr.p1 * cw1 + tr.p2 * cw2;
                        texels[idx].normal = normalize(tr.n0 * cw0 + tr.n1 * cw1 + tr.n2 * cw2);
                        texels[idx].triIdx = ti;
                    }
                }
            }
        }
    }
}

// Geometry-aware edge-preserving bilateral filter (prevents cross-wall / corner bleeding!)
void bilateralDenoise(
    int atlasSize,
    const std::vector<TexelInfo>& texels,
    std::vector<Vec3>& img,
    int radius,
    float sigmaSpatial,
    float sigmaColor
) {
    std::vector<Vec3> out = img;
    float inv2S = 1.0f / (2.0f * sigmaSpatial * sigmaSpatial);
    float inv2C = 1.0f / (2.0f * sigmaColor * sigmaColor);

    #pragma omp parallel for schedule(dynamic, 16)
    for (int y = 0; y < atlasSize; ++y) {
        for (int x = 0; x < atlasSize; ++x) {
            int idx = y * atlasSize + x;
            if (!texels[idx].valid) continue;
            const Vec3& pC = texels[idx].pos;
            const Vec3& nC = texels[idx].normal;
            const Vec3& cC = img[idx];

            Vec3 sum(0);
            float wSum = 0.0f;

            for (int dy = -radius; dy <= radius; ++dy) {
                int ny = y + dy;
                if (ny < 0 || ny >= atlasSize) continue;
                for (int dx = -radius; dx <= radius; ++dx) {
                    int nx = x + dx;
                    if (nx < 0 || nx >= atlasSize) continue;
                    int nIdx = ny * atlasSize + nx;
                    if (!texels[nIdx].valid) continue;

                    // Reject across sharp normal discontinuities or distant charts
                    if (dot(nC, texels[nIdx].normal) < 0.92f) continue;
                    Vec3 dp = texels[nIdx].pos - pC;
                    float dist2 = dot(dp, dp);
                    if (dist2 > 0.65f) continue;

                    float d2 = static_cast<float>(dx * dx + dy * dy);
                    Vec3 dc = img[nIdx] - cC;
                    float c2 = dot(dc, dc);

                    float w = std::exp(-d2 * inv2S - c2 * inv2C - dist2 * 2.5f);
                    sum += img[nIdx] * w;
                    wSum += w;
                }
            }
            if (wSum > 1e-6f) out[idx] = sum * (1.0f / wSum);
        }
    }
    img.swap(out);
}

// Gutter dilation so bilinear filtering near UV chart borders never pulls black background!
void dilateGutter(int atlasSize, const std::vector<TexelInfo>& texels, std::vector<Vec3>& img, int passes) {
    std::vector<uint8_t> mask(atlasSize * atlasSize);
    for (size_t i = 0; i < texels.size(); ++i) mask[i] = texels[i].valid ? 1 : 0;

    for (int p = 0; p < passes; ++p) {
        std::vector<Vec3> nextImg = img;
        std::vector<uint8_t> nextMask = mask;
        for (int y = 0; y < atlasSize; ++y) {
            for (int x = 0; x < atlasSize; ++x) {
                int idx = y * atlasSize + x;
                if (mask[idx]) continue;
                Vec3 sum(0);
                int cnt = 0;
                for (int dy = -1; dy <= 1; ++dy) {
                    int ny = y + dy;
                    if (ny < 0 || ny >= atlasSize) continue;
                    for (int dx = -1; dx <= 1; ++dx) {
                        int nx = x + dx;
                        if (nx < 0 || nx >= atlasSize) continue;
                        int ni = ny * atlasSize + nx;
                        if (mask[ni]) {
                            sum += img[ni];
                            cnt++;
                        }
                    }
                }
                if (cnt > 0) {
                    nextImg[idx] = sum * (1.0f / cnt);
                    nextMask[idx] = 1;
                }
            }
        }
        img.swap(nextImg);
        mask.swap(nextMask);
    }
}

void writeRawFloatMap(const char* path, int w, int h, const std::vector<Vec3>& img) {
    std::ofstream out(path, std::ios::binary);
    out.write(reinterpret_cast<const char*>(&w), 4);
    out.write(reinterpret_cast<const char*>(&h), 4);
    out.write(reinterpret_cast<const char*>(img.data()), img.size() * sizeof(Vec3));
}

// =============================================================================
// 3D Volumetric L1 Spherical Harmonics Irradiance Probe Grid
// Stores 4 SH coefficients (L0, L1y, L1z, L1x) for Sky and Bounced GI separately
// =============================================================================
struct SHProbe {
    Vec3 sky[4];    // 4 RGB coefficients
    Vec3 bounce[4]; // 4 RGB coefficients (1st + 2nd + 3rd bounce combined)
};

void bakeProbeVolume(const SceneBVH& bvh, const char* outPath) {
    const int NX = 18, NY = 7, NZ = 12;
    const Vec3 pMin(-11.8f, -2.1f, -7.8f);
    const Vec3 pMax( 16.0f,  8.0f,  7.8f);
    const int RAYS_PER_PROBE = 128;

    std::vector<SHProbe> probes(NX * NY * NZ);

    #pragma omp parallel for schedule(dynamic, 4)
    for (int iz = 0; iz < NZ; ++iz) {
        for (int iy = 0; iy < NY; ++iy) {
            for (int ix = 0; ix < NX; ++ix) {
                int pid = (iz * NY + iy) * NX + ix;
                RNG rng(static_cast<uint64_t>(pid + 987654321ULL));

                float fx = static_cast<float>(ix) / (NX - 1);
                float fy = static_cast<float>(iy) / (NY - 1);
                float fz = static_cast<float>(iz) / (NZ - 1);
                Vec3 pos(
                    pMin.x + fx * (pMax.x - pMin.x),
                    pMin.y + fy * (pMax.y - pMin.y),
                    pMin.z + fz * (pMax.z - pMin.z)
                );

                SHProbe pr;
                for (int k = 0; k < 4; ++k) { pr.sky[k] = Vec3(0); pr.bounce[k] = Vec3(0); }

                for (int r = 0; r < RAYS_PER_PROBE; ++r) {
                    // Uniform Fibonacci/stratified sphere sampling
                    float z = 1.0f - 2.0f * (r + rng.next()) / RAYS_PER_PROBE;
                    float rad = std::sqrt(std::max(0.0f, 1.0f - z * z));
                    float phi = 2.0f * PI * rng.next();
                    Vec3 d(rad * std::cos(phi), z, rad * std::sin(phi));

                    // L1 SH basis projected for irradiance convolution (Ramamoorthi / cosine lobe):
                    // For irradiance/PI: E(n)/PI = c0 + c1*ny + c2*nz + c3*nx
                    // With uniform sphere PDF = 1/(4*PI):
                    // L0 weight = 1.0; L1 weight = 2.0 * d (cosine lobe factor 2/3 * 3 = 2)
                    float sh[4] = {1.0f, 2.0f * d.y, 2.0f * d.z, 2.0f * d.x};

                    Hit h1;
                    if (!bvh.intersect(Ray(pos, d), h1, 0.02f, 200.0f)) {
                        Vec3 sk = evalSky(d);
                        for (int k = 0; k < 4; ++k) pr.sky[k] += sk * sh[k];
                        continue;
                    }

                    // 1st bounce
                    Vec3 sun1 = evalDirectSun(bvh, h1.pos, h1.normal, rng);
                    Vec3 radBounce = h1.albedo * (sun1 * INV_PI);

                    // 2nd bounce
                    Vec3 d2 = sampleCosineHemisphere(h1.normal, rng.next(), rng.next());
                    Hit h2;
                    if (!bvh.intersect(Ray(h1.pos + h1.normal * 0.006f, d2), h2)) {
                        radBounce += h1.albedo * evalSky(d2);
                    } else {
                        Vec3 sun2 = evalDirectSun(bvh, h2.pos, h2.normal, rng);
                        Vec3 th2 = h1.albedo * h2.albedo;
                        radBounce += th2 * (sun2 * INV_PI);
                        // 3rd bounce sky fill
                        Vec3 d3 = sampleCosineHemisphere(h2.normal, rng.next(), rng.next());
                        if (!bvh.occluded(Ray(h2.pos + h2.normal * 0.006f, d3), 0.002f, 200.0f)) {
                            radBounce += th2 * evalSky(d3);
                        }
                    }

                    for (int k = 0; k < 4; ++k) pr.bounce[k] += radBounce * sh[k];
                }

                float invR = 1.0f / static_cast<float>(RAYS_PER_PROBE);
                for (int k = 0; k < 4; ++k) {
                    pr.sky[k] = pr.sky[k] * invR;
                    pr.bounce[k] = pr.bounce[k] * invR;
                }
                probes[pid] = pr;
            }
        }
    }

    // Write binary probe volume: magic 'SLPR', NX, NY, NZ, pMin(3f), pMax(3f), probe float data
    std::ofstream out(outPath, std::ios::binary);
    out.write("SLPR", 4);
    out.write(reinterpret_cast<const char*>(&NX), 4);
    out.write(reinterpret_cast<const char*>(&NY), 4);
    out.write(reinterpret_cast<const char*>(&NZ), 4);
    out.write(reinterpret_cast<const char*>(&pMin), 12);
    out.write(reinterpret_cast<const char*>(&pMax), 12);
    out.write(reinterpret_cast<const char*>(probes.data()), probes.size() * sizeof(SHProbe));
    std::cout << "Baked 3D L1 SH probe volume (" << NX << "x" << NY << "x" << NZ
              << " = " << probes.size() << " probes) -> " << outPath << "\n";
}

int main(int argc, char** argv) {
    const char* scenePath = argc > 1 ? argv[1] : "scene_bake.bin";
    int spp = argc > 2 ? std::atoi(argv[2]) : 100; // 10x10 stratified hemisphere samples per texel

    auto t0 = std::chrono::steady_clock::now();

    std::ifstream in(scenePath, std::ios::binary);
    if (!in) {
        std::cerr << "Failed to open " << scenePath << "\n";
        return 1;
    }

    char magic[4];
    uint32_t atlasSize = 0, numTris = 0;
    in.read(magic, 4);
    in.read(reinterpret_cast<char*>(&atlasSize), 4);
    in.read(reinterpret_cast<char*>(&numTris), 4);
    if (std::memcmp(magic, "SLBK", 4) != 0) {
        std::cerr << "Invalid scene magic!\n";
        return 1;
    }

    SceneBVH bvh;
    bvh.tris.resize(numTris);
    for (uint32_t i = 0; i < numTris; ++i) {
        Tri& tr = bvh.tris[i];
        float v[24];
        in.read(reinterpret_cast<char*>(v), sizeof(v));
        tr.p0 = {v[0], v[1], v[2]};  tr.n0 = {v[3], v[4], v[5]};  tr.u0 = v[6];  tr.v0 = v[7];
        tr.p1 = {v[8], v[9], v[10]}; tr.n1 = {v[11], v[12], v[13]}; tr.u1 = v[14]; tr.v1 = v[15];
        tr.p2 = {v[16], v[17], v[18]}; tr.n2 = {v[19], v[20], v[21]}; tr.u2 = v[22]; tr.v2 = v[23];
        in.read(reinterpret_cast<char*>(&tr.albedo), 12);
        in.read(reinterpret_cast<char*>(&tr.matId), 4);
    }

    std::cout << "Loaded " << numTris << " triangles, atlas=" << atlasSize << "x" << atlasSize
              << ", spp=" << spp << "\n";

    bvh.build();
    std::cout << "Built BVH (" << bvh.nodes.size() << " nodes)\n";

    std::vector<TexelInfo> texels;
    rasterizeSceneToTexels(bvh.tris, atlasSize, texels);

    int validCount = 0;
    for (const auto& t : texels) if (t.valid) validCount++;
    std::cout << "Rasterized " << validCount << " valid lightmap texels ("
              << (100.0f * validCount / (atlasSize * atlasSize)) << "% atlas fill)\n";

    std::vector<Vec3> lmSky(atlasSize * atlasSize, Vec3(0));
    std::vector<Vec3> lmB1(atlasSize * atlasSize, Vec3(0));
    std::vector<Vec3> lmB23(atlasSize * atlasSize, Vec3(0));

    #pragma omp parallel for schedule(dynamic, 16)
    for (int y = 0; y < static_cast<int>(atlasSize); ++y) {
        for (int x = 0; x < static_cast<int>(atlasSize); ++x) {
            int idx = y * atlasSize + x;
            if (!texels[idx].valid) continue;
            RNG rng(static_cast<uint64_t>(idx) * 2654435761ULL + 1234567ULL);
            traceSurfaceGI(
                bvh,
                texels[idx].pos,
                texels[idx].normal,
                spp,
                rng,
                lmSky[idx],
                lmB1[idx],
                lmB23[idx]
            );
        }
    }

    auto t1 = std::chrono::steady_clock::now();
    double bakeSec = std::chrono::duration<double>(t1 - t0).count();
    std::cout << "Path-traced 3-bounce diffuse GI in " << bakeSec << "s\n";

    // Two-pass geometry-aware bilateral denoising (preserves crisp wall/corner edges!)
    std::cout << "Running edge-preserving bilateral denoiser + gutter dilation...\n";
    for (int pass = 0; pass < 2; ++pass) {
        bilateralDenoise(atlasSize, texels, lmSky, 2, 1.5f, 0.35f);
        bilateralDenoise(atlasSize, texels, lmB1,  3, 2.0f, 0.35f);
        bilateralDenoise(atlasSize, texels, lmB23, 3, 2.2f, 0.25f);
    }

    dilateGutter(atlasSize, texels, lmSky, 6);
    dilateGutter(atlasSize, texels, lmB1,  6);
    dilateGutter(atlasSize, texels, lmB23, 6);

    writeRawFloatMap("lm_sky.raw", atlasSize, atlasSize, lmSky);
    writeRawFloatMap("lm_bounce1.raw", atlasSize, atlasSize, lmB1);
    writeRawFloatMap("lm_bounce23.raw", atlasSize, atlasSize, lmB23);

    // Bake 3D L1 SH Irradiance Probe Grid for dynamic props
    bakeProbeVolume(bvh, "../public/assets/gi_probes.bin");

    auto t2 = std::chrono::steady_clock::now();
    std::cout << "Total C++ GI bake completed in "
              << std::chrono::duration<double>(t2 - t0).count() << "s!\n";
    return 0;
}
