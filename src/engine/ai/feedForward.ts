interface DenseLayer {
  weights: number[][];
  bias: number[];
}

/** Hidden layers use ReLU. Output logits or values are left untransformed. */
export function feedForward(input: number[], layers: DenseLayer[]) {
  let values = input;
  for (let layer = 0; layer < layers.length; layer++) {
    const { weights, bias } = layers[layer];
    const next = new Array<number>(bias.length);
    for (let unit = 0; unit < next.length; unit++) {
      const row = weights[unit];
      let sum = bias[unit];
      for (let i = 0; i < row.length; i++) sum += row[i] * values[i];
      next[unit] = layer + 1 === layers.length ? sum : Math.max(0, sum);
    }
    values = next;
  }
  return values;
}
