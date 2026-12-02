/* Voice and model catalogue shared by the popup and the speech engine. */
export const MODELS = {
  compact: {
    id: 'compact',
    file: 'onnx/model_quantized.onnx',
    bytes: 92361116,
    label: 'Recommended — 8-bit (88 MB)'
  },
  fast: {
    id: 'fast',
    file: 'onnx/model.onnx',
    bytes: 325532232,
    label: 'High precision — 32-bit (311 MB)'
  }
};

export const VOICES = [
  { id: 'af_heart', label: 'Heart · US female, warm' },
  { id: 'af_bella', label: 'Bella · US female, bright' },
  { id: 'af_nicole', label: 'Nicole · US female, soft' },
  { id: 'af_sarah', label: 'Sarah · US female, clear' },
  { id: 'af_sky', label: 'Sky · US female, light' },
  { id: 'am_michael', label: 'Michael · US male, steady' },
  { id: 'am_adam', label: 'Adam · US male, deep' },
  { id: 'am_fenrir', label: 'Fenrir · US male, textured' },
  { id: 'bf_emma', label: 'Emma · UK female' },
  { id: 'bf_isabella', label: 'Isabella · UK female' },
  { id: 'bm_george', label: 'George · UK male' },
  { id: 'bm_lewis', label: 'Lewis · UK male' }
];
