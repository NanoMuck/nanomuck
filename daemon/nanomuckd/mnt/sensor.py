"""MNT milestone 9: from a sensor bridge to a number on a chip (docs/mnt/SENSOR_CHIP.md).

``sensor-bridge-amplifier`` sizes the read-out chain of a resistive (Wheatstone) bridge sensor: the
amplifier gain that fills the ADC, the noise of the bridge and the amplifier, the ADC step, and what
all of that means in units of the measured quantity. It is the hand-off from showcase project 4
(the pressure sensor) to project 10 (the sensor with its read-out chip). Pure Python, label
"formula"; a circuit simulation of the amplifier belongs in the analog flow (ngspice), not here.
"""

from __future__ import annotations

import math

from nanomuckd.mnt.registry import Calculator, CalculatorError, Example, Input, Output, register

K_B = 1.380649e-23  # J/K (exact)


def _bridge_amplifier(values: dict) -> dict:
    excitation = values["excitation_v"]
    span_v = values["full_scale_mv_v"] * 1e-3 * excitation
    offset_v = abs(values.get("offset_mv_v") or 0.0) * 1e-3 * excitation
    fraction = values["adc_fraction"]
    gain = fraction * values["adc_span_v"] / (span_v + offset_v)
    if gain <= 0 or math.isinf(values["adc_span_v"] / gain):
        raise CalculatorError(
            "The gain comes out far too small to calculate with; check the share of the ADC, its "
            "span and the sensor signal"
        )
    e_bridge = math.sqrt(4.0 * K_B * values["temperature_k"] * values["bridge_ohm"])
    e_amp = values["amp_noise_nv_rthz"] * 1e-9
    e_total = math.hypot(e_bridge, e_amp)
    noise_rms = e_total * math.sqrt(values["bandwidth_hz"])
    lsb_input = values["adc_span_v"] / 2 ** int(values["adc_bits"]) / gain
    quantization_rms = lsb_input / math.sqrt(12.0)
    combined = math.hypot(noise_rms, quantization_rms)
    per_unit = span_v / values["full_scale_value"]  # V at the bridge per unit of the measurand
    warnings = []
    if quantization_rms > noise_rms:
        warnings.append(
            "The steps of the ADC are larger than the noise: more gain, a smaller ADC span or more "
            "bits would show finer changes."
        )
    if int(values["adc_bits"]) != values["adc_bits"]:
        raise CalculatorError("The number of ADC bits must be a whole number")
    return {
        "bridge_full_scale_v": span_v,
        "gain": gain,
        "gain_db": 20.0 * math.log10(gain),
        "bridge_power_w": excitation**2 / values["bridge_ohm"],
        "bridge_noise_v_rthz": e_bridge,
        "noise_rms_v": noise_rms,
        "lsb_input_v": lsb_input,
        "total_rms_v": combined,
        "resolution": combined / per_unit,
        "snr_db": 20.0 * math.log10(span_v / combined),
        "warnings": warnings,
    }


register(
    Calculator(
        id="sensor-bridge-amplifier",
        title="Bridge sensor read-out: gain, noise and resolution",
        area="sensor",
        milestone=9,
        summary="Choose the amplifier gain for a bridge sensor and its analog-to-digital converter "
        "(ADC), and see the smallest change of the measured quantity that is not lost in noise.",
        formula="V_FS = S·V_ex;  G = f·V_ADC / (V_FS + |V_off|);  e_R = √(4k_B·T·R);  "
        "v_n = √(e_R² + e_amp²)·√B;  LSB_in = V_ADC / (2ᴺ·G);  "
        "σ = √(v_n² + LSB_in²/12);  resolution = σ·FS / V_FS;  SNR = 20·log10(V_FS/σ)",
        limits=(
            "Full bridge with four equal arms of resistance R, so its output resistance is R and "
            "the excitation sees R.",
            "White noise only, ideal ADC (no INL/DNL), amplifier gain exact and noise-free "
            "beyond its input noise density.",
            "The filter is ideal and cuts off sharply at the given bandwidth; for a simple RC "
            "low-pass with this corner frequency multiply the noise by √(π/2).",
            "1/f noise, amplifier offset drift, bridge temperature drift and excitation noise "
            "are not included; for slow signals they usually dominate.",
            "A circuit-level check of the amplifier (stability, input range, common mode) needs a "
            "circuit simulation in the analog flow.",
        ),
        sources=(
            "Johnson–Nyquist noise: H. Nyquist, Phys. Rev. 32, 110 (1928).",
            "Quantization noise LSB/√12: W. R. Bennett, Bell Syst. Tech. J. 27, 446 (1948).",
            "Bridge read-out practice: R. Pallás-Areny and J. G. Webster, Sensors and Signal "
            "Conditioning, 2nd ed., Wiley 2001.",
        ),
        inputs=(
            Input("excitation_v", "Bridge excitation", "V", minimum=0, exclusive_minimum=True),
            Input("bridge_ohm", "Bridge arm resistance", "Ω", minimum=0, exclusive_minimum=True),
            Input(
                "full_scale_mv_v",
                "Bridge output at full scale",
                "mV/V",
                minimum=0,
                exclusive_minimum=True,
                help="From the bridge calculator or your measurement.",
            ),
            Input(
                "full_scale_value",
                "Full-scale value of the measured quantity",
                "unit of the quantity",
                minimum=0,
                exclusive_minimum=True,
                help="For example 100 for a 100 kPa sensor; the resolution comes out in the same "
                "unit.",
            ),
            Input(
                "offset_mv_v",
                "Bridge offset",
                "mV/V",
                optional=True,
                help="Zero-pressure output; the gain leaves room for it.",
            ),
            Input("adc_bits", "ADC resolution", "bit", minimum=1, maximum=32),
            Input("adc_span_v", "ADC input span", "V", minimum=0, exclusive_minimum=True),
            Input(
                "adc_fraction",
                "Fraction of the ADC span to use at full scale",
                "",
                minimum=0,
                maximum=1,
                exclusive_minimum=True,
                help="For example 0.8 to keep 20 % head-room.",
            ),
            Input("amp_noise_nv_rthz", "Amplifier input noise density", "nV/√Hz", minimum=0),
            Input("bandwidth_hz", "Signal bandwidth", "Hz", minimum=0, exclusive_minimum=True),
            Input("temperature_k", "Bridge temperature", "K", minimum=0, exclusive_minimum=True),
        ),
        outputs=(
            Output("bridge_full_scale_v", "Bridge output at full scale", "V"),
            Output("gain", "Required amplifier gain", "V/V"),
            Output("gain_db", "Required amplifier gain", "dB"),
            Output("bridge_power_w", "Power in the bridge", "W"),
            Output("bridge_noise_v_rthz", "Bridge thermal noise density", "V/√Hz"),
            Output("noise_rms_v", "Input-referred noise (bridge + amplifier)", "V rms"),
            Output("lsb_input_v", "ADC step referred to the bridge", "V"),
            Output("total_rms_v", "Total input-referred noise incl. quantization", "V rms"),
            Output(
                "resolution", "Resolution of the measured quantity (1 σ)", "unit of the quantity"
            ),
            Output("snr_db", "Full scale to noise", "dB"),
        ),
        compute=_bridge_amplifier,
        examples=(
            Example(
                "20 mV/V bridge of 5 kΩ at 5 V, 16-bit ADC of 2.5 V, 80 % used, 10 nV/√Hz, 100 Hz, "
                "300 K",
                {
                    "excitation_v": 5,
                    "bridge_ohm": 5000,
                    "full_scale_mv_v": 20,
                    "full_scale_value": 100,
                    "adc_bits": 16,
                    "adc_span_v": 2.5,
                    "adc_fraction": 0.8,
                    "amp_noise_nv_rthz": 10,
                    "bandwidth_hz": 100,
                    "temperature_k": 300,
                },
                {
                    "bridge_full_scale_v": 0.1,
                    "gain": 20.0,
                    "bridge_power_w": 0.005,
                    "bridge_noise_v_rthz": 9.10159e-9,
                    "noise_rms_v": 1.352179e-7,
                    "lsb_input_v": 1.907349e-6,
                    "total_rms_v": 5.66965e-7,
                    "resolution": 5.66965e-4,
                    "snr_db": 104.929,
                },
                tolerance=1e-4,
                reference="Hand calculation: V_FS = 0.020·5 = 0.1 V; G = 0.8·2.5/0.1 = 20; 4kTR = "
                "8.283894e-17 V²/Hz → 9.10159 nV/√Hz; √(82.839 + 100) nV/√Hz · 10 = 135.218 nV; "
                "LSB_in = 2.5/65536/20 = 1.907349 µV, /√12 = 550.605 nV; σ = 566.965 nV; "
                "resolution = σ/(1 mV per unit) = 5.66965e-4; SNR = 20·log10(0.1/σ) = 104.929 dB.",
            ),
        ),
    )
)
