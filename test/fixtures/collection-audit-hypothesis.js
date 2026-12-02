// Recovery tests need a proposed counterexample. An empty review has no
// diagnostic to resolve; its ordinary completion path is tested separately.
export function collectionAuditHypothesis(entrypoint = 'collectItems', predictedValue = []) {
  return {findings: [{entrypoint, requirement: 'Reject invalid input even for empty collections',
    location: `${entrypoint} input validation`, fixture: `assert.throws(() => ${entrypoint}(null));`,
    expected: 'Throws Error', predicted: `Returns ${JSON.stringify(predictedValue)}`,
    contrast: {observable: 'outcome', expectedJson: '{"kind":"throw"}',
      predictedJson: JSON.stringify({kind: 'return', value: predictedValue})},
  }], note: 'Unverified source hypothesis; compare with actual execution.'};
}
