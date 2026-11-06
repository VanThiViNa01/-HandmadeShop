// Display hints only. Backend independently authorizes every mutation.
export function usesCombinedWorkflow(_request, workflow) {
  return workflow?.mode === 'v2' && workflow?.registration_valid === true
    && workflow?.feature_enabled === true && workflow?.ready === true && workflow?.writes_enabled === true
}
export function permitsLegacyControls(workflow) {
  return workflow?.mode === 'legacy' && workflow?.legacy_allowed === true
}
