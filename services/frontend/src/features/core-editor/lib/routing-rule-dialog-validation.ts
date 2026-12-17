import type { Issue, RoutingRule } from '@waylane/xray-config-kit'
import { validateRoutingRuleDraft } from '@waylane/xray-config-kit'
import type { TFunction } from 'i18next'
import { z } from 'zod'
import { isValidXrayPortList } from './xray-port-list-validation'

function requiredRoutingTargetMessage(t: TFunction): string {
  return t('coreEditor.routing.validation.requiresOutboundOrBalancer', {
    defaultValue: 'Set an outbound tag or a balancer tag so the rule knows where to send traffic.',
  })
}

function checkFormRoutingTarget(data: { outboundTag?: string; balancerTag?: string }, ctx: z.RefinementCtx, t: TFunction): void {
  const outbound = typeof data.outboundTag === 'string' ? data.outboundTag.trim() : ''
  const balancer = typeof data.balancerTag === 'string' ? data.balancerTag.trim() : ''
  if (outbound || balancer) return
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    path: ['outboundTag'],
    message: requiredRoutingTargetMessage(t),
  })
}

export function createRoutingRuleDialogFormSchema(t: TFunction) {
  const portList = z.string().optional().refine(value => value == null || value.trim() === '' || isValidXrayPortList(value), {
    message: t('coreEditor.routing.validation.portRange', {
      defaultValue: 'Port must be a port number or list like 443, 1000-2000,444.',
    }),
  })
  return z.object({
    outboundTag: z.string().optional(),
    balancerTag: z.string().optional(),
    port: portList,
    sourcePort: portList,
    localPort: portList,
    vlessRoute: portList,
  }).passthrough().superRefine((data, ctx) => checkFormRoutingTarget(data, ctx, t))
}

export function collectRoutingRuleDialogFormErrors(values: Record<string, string>, t: TFunction): Array<{ name: string; message: string }> {
  const parsed = createRoutingRuleDialogFormSchema(t).safeParse(values)
  if (parsed.success) return []
  return parsed.error.issues
    .map(issue => ({
      name: String(issue.path[0] ?? ''),
      message: issue.message,
    }))
    .filter(issue => issue.name !== '')
}

type RoutingIssueContext = {
  readonly outboundTags: readonly string[]
  readonly balancerTags: readonly string[]
  readonly t: TFunction
}

function missingTargetIssue(issues: Issue[], outbound: string, balancer: string, t: TFunction): Issue[] {
  if (outbound || balancer) return []
  const duplicate = issues.some(issue => issue.severity === 'error' && /outboundTag|balancerTag/i.test(issue.path))
  if (duplicate) return []
  return [{
    code: 'routing.target.required',
    severity: 'error',
    category: 'semantic',
    path: '/outboundTag',
    message: requiredRoutingTargetMessage(t),
  }]
}

function unknownOutboundIssue(tag: string, ctx: RoutingIssueContext): Issue[] {
  if (!tag || ctx.outboundTags.length === 0 || ctx.outboundTags.includes(tag)) return []
  return [{
    code: 'routing.outbound.unknown',
    severity: 'error',
    category: 'semantic',
    path: '/outboundTag',
    message: ctx.t('coreEditor.routing.validation.unknownOutboundTag', {
      defaultValue: 'Outbound tag "{{tag}}" is not defined on this profile.',
      tag,
    }),
  }]
}

function unknownBalancerIssue(tag: string, ctx: RoutingIssueContext): Issue[] {
  if (!tag || ctx.balancerTags.length === 0 || ctx.balancerTags.includes(tag)) return []
  return [{
    code: 'routing.balancer.unknown',
    severity: 'error',
    category: 'semantic',
    path: '/balancerTag',
    message: ctx.t('coreEditor.routing.validation.unknownBalancerTag', {
      defaultValue: 'Balancer tag "{{tag}}" is not defined under routing.balancers.',
      tag,
    }),
  }]
}

/** Combine kit validation with editor checks of membership and target presence, in display order. */
export function collectRoutingRuleDialogIssues(rule: RoutingRule, ctx: RoutingIssueContext): Issue[] {
  const issues = [...validateRoutingRuleDraft(rule)]
  const outbound = String(rule.outboundTag ?? '').trim()
  const balancer = String(rule.balancerTag ?? '').trim()
  return [
    ...issues,
    ...missingTargetIssue(issues, outbound, balancer, ctx.t),
    ...unknownOutboundIssue(outbound, ctx),
    ...unknownBalancerIssue(balancer, ctx),
  ]
}

export function routingRuleDialogHasBlockingErrors(issues: readonly Issue[]): boolean {
  return issues.some(i => i.severity === 'error')
}
