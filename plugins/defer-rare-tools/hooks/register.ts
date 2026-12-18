import type { Register } from 'claude-code'

// Each of these serves one narrow flow: ReportFindings only /code-review,
// whose instructions name it; ShareOnboardingGuide only the onboarding guide;
// SendFeedback only the occasional feedback draft; Workflow only a run the
// user opts into; ScheduleWakeup only /loop with no interval, whose
// instructions name it. Behind ToolSearch the prompt lists them by name alone,
// so they stay usable when asked for. A session without ToolSearch has no way
// to load a deferred tool, so there the engine's placement stands.
const rare = ['ReportFindings', 'ShareOnboardingGuide', 'SendFeedback', 'Workflow', 'ScheduleWakeup']

export const register: Register = on => {
  on('tool.describe', { tool: rare }, async ($, e, next) => {
    const described = await next(e)
    const tools = await $.tool.list()
    return tools.some(tool => tool.name === 'ToolSearch') ? { ...described, isDeferred: true } : described
  })
}
