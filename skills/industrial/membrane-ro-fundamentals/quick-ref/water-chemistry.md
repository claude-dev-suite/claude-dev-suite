# §4 — Water Chemistry Essentials

> Reference for the `industrial/membrane-ro-fundamentals` skill — loaded on demand from SKILL.md.

## §4 — Water Chemistry Essentials

### 4.1 Conductivity / TDS quick reference (25 °C)

| Water type | TDS (mg/L) | Conductivity (µS/cm) |
|---|---|---|
| Seawater (open ocean) | 32 000–38 000 | 50 000–58 000 |
| Mediterranean / Red Sea | 38 000–43 000 | 58 000–65 000 |
| High brackish | 5 000–15 000 | 7 000–22 000 |
| Low brackish / well | 1 000–5 000 | 1 500–7 500 |
| Tap (municipal) | 100–500 | 150–750 |
| 1st-pass RO permeate (SW feed) | 200–500 | 300–800 |
| 1st-pass RO permeate (BW feed) | 10–50 | 15–80 |
| 2nd-pass RO permeate | 1–5 | 1.5–8 |
| Mixed-bed DI / EDI product | < 0.1 | < 0.1 |
| USP PW limit (Stage 1) | — | ≤ 1.3 |
| 18.2 MΩ·cm UPW | < 0.06 | **0.055** (theoretical limit) |

Conversion rule (NaCl-dominated): `TDS [ppm] ≈ 0.64 × κ [µS/cm]` for brackish; 0.55–0.70 for seawater.

### 4.2 Typical seawater ion composition (mg/L)

| Ion | Atlantic | Mediterranean | Red Sea |
|---|---|---|---|
| Na⁺ | 10 800 | 12 700 | 13 500 |
| Cl⁻ | 19 400 | 22 900 | 24 100 |
| SO₄²⁻ | 2 700 | 3 200 | 3 400 |
| Mg²⁺ | 1 290 | 1 480 | 1 590 |
| Ca²⁺ | 410 | 470 | 510 |
| K⁺ | 390 | 470 | 500 |
| HCO₃⁻ | 142 | 150 | 165 |
| Br⁻ | 67 | 76 | 80 |
| Sr²⁺ | 8 | 9 | 13 |
| B (total) | 4.5 | 5.2 | 6.5 |
| **TDS** | **35 200** | **41 500** | **44 000** |

### 4.3 pH effects on rejection (pKa-driven)

| Species | pKa @ 25 °C | Practical impact |
|---|---|---|
| **Boron** (H₃BO₃ ⇌ B(OH)₄⁻) | 9.14–9.24 | 85–92 % @ pH 8 → > 98 % @ pH 10.5. **Double-pass with high-pH 2nd pass** is the industry standard for SWRO boron removal |
| **Silica** (H₄SiO₄ ⇌ H₃SiO₄⁻) | 9.84 | Higher pH → higher rejection but raises scaling risk |
| **Ammonia** (NH₄⁺ ⇌ NH₃) | 9.25 | Below pKa: 95 % rejection; above pKa: NH₃ passes (DW concern) |
| **CO₂ / HCO₃⁻ / CO₃²⁻** | 6.35 / 10.33 | At pH < 7 dominated by CO₂ which passes freely; **dose NaOH after RO** to convert to HCO₃⁻ before EDI |

### 4.4 SDI interpretation (ASTM D4189-23)

| SDI₁₅ | Interpretation | Action |
|---|---|---|
| < 1 | Excellent | Years between fouling events |
| 1–3 | Acceptable | Months between CIP |
| 3–5 | Marginal | Frequent CIP likely; consider UF |
| > 5 | Unacceptable | UF / coagulation / multimedia required |

Caveat: SDI is filter-brand-dependent; Modified Fouling Index (MFI) is more rigorous.

### 4.5 Free chlorine / ORP

- Polyamide TFC tolerance: < 0.1 ppm free Cl₂ continuous
- ORP target after dechlorination: **< 200 mV** at RO inlet (some specs < 150 mV)
- SBS (sodium bisulfite) dosing: **1.46 mg per mg Cl₂** stoichiometric; practical **1.8–3.0 mg/mg** (1.5–2.5× excess)
- Cumulative dose damage tracked in ppm·h — see `membrane-troubleshooting` §3

### 4.6 Scaling indices

**LSI (Langelier)** — for TDS < 10 000 mg/L (ASTM D3739-19):
```
LSI = pH_actual − pH_s
pH_s = (9.3 + A + B) − (C + D)
  A = f(TDS)
  B = f(T)
  C = f(Ca²⁺ hardness)
  D = f(alkalinity)
```
LSI > 0 → CaCO₃ scaling tendency. Target: LSI(concentrate) < 0 without antiscalant; < +1.8 with effective inhibitor; up to +2.5 with strong dosing.

**S&DSI (Stiff & Davis)** — for TDS > 10 000 mg/L (ASTM D4582):
```
S&DSI = pH − pK2 + pKs − p[Ca²⁺] − p[HCO₃⁻]
```
Same interpretation as LSI; targets typically < +1.0 with antiscalant.

⚠️ Saturation indices must be computed at the **concentrate** (last element), not feed — the concentrate is where supersaturation actually occurs.
