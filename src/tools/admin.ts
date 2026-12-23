import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Tuteliq, WebhookEventType, ConsentType, AuditAction, BreachSeverity, BreachStatus, BreachNotificationStatus } from '@tuteliq/sdk';
import { severityEmoji, formatQuota, formatUsageSummary, formatSafetyClassification, formatApiStatus, formatComponentPing, formatFleet, formatFleetDevice, formatDsaReportSummary } from '../formatters.js';

// Key order matches the inline annotation literals used in detection.ts/
// analysis.ts (readOnlyHint, openWorldHint, destructiveHint) rather than the
// order these constants previously used. Semantically identical either way --
// JSON object key order carries no meaning in the MCP protocol -- but this was
// the one objective difference found while investigating an unexplained
// per-tool approval-gating report (batch_analyze/get_policy showing "No
// approval received" in a client while structurally-identical tools worked).
// No code anywhere in this stack implements approval gating, so the report is
// very likely client-side, not caused by this; harmonizing anyway since it's
// zero-risk and removes the only discrepancy on record.
const READ_ONLY = { readOnlyHint: true, openWorldHint: false, destructiveHint: false } as const;
/**
 * The webhook tools that genuinely reach an open world.
 *
 * `openWorldHint` is false on a tool that only reads from or writes to our own
 * service: a closed domain, like a database query rather than a web search.
 * Claiming otherwise over-states what a tool might touch, which is what the
 * previous blanket `true` did. Two other kinds of tool also claim it, for
 * their own reasons: see hints.ts.
 *
 * These three are different in kind. `test_webhook` dispatches a payload to a
 * customer-supplied URL; `create_webhook` and `update_webhook` configure that
 * destination. All three can therefore cause a request to a host we do not
 * control and cannot vouch for.
 */
const EXTERNAL_DESTINATION = { readOnlyHint: false, openWorldHint: true, destructiveHint: false } as const;
/**
 * `update_webhook` is both: it points at an external destination AND it
 * overwrites an existing configuration, which is why it was DESTRUCTIVE before
 * this change. Keeping `destructiveHint: true` is deliberate. Reusing
 * EXTERNAL_DESTINATION here would have quietly downgraded it to false, and a
 * destructive hint is what tells a client to confirm before calling.
 */
const EXTERNAL_DESTINATION_DESTRUCTIVE = { readOnlyHint: false, openWorldHint: true, destructiveHint: true } as const;
const ADDITIVE = { readOnlyHint: false, openWorldHint: false, destructiveHint: false } as const;
const DESTRUCTIVE = { readOnlyHint: false, openWorldHint: false, destructiveHint: true } as const;

export interface AdminToolOptions {
  /** create_webhook and update_webhook, which choose where incidents and verification results are sent. */
  webhookDestinations?: boolean;
}

export function registerAdminTools(server: McpServer, client: Tuteliq, options: AdminToolOptions = {}): void {

  // =========================================================================
  // Webhook Management
  // =========================================================================

  server.registerTool(
    'list_webhooks',
    {
      title: 'List Webhooks',
      description: "List the account's webhooks with their name, URL, subscribed events, whether each is active, and ID. Start here to find the ID that the other webhook tools need. Signing secrets are not shown.",
      annotations: READ_ONLY,
      inputSchema: {},
    },
    async () => {
      const result = await client.listWebhooks();
      if (result.webhooks.length === 0) {
        return { content: [{ type: 'text', text: 'No webhooks configured.' }] };
      }
      const lines = result.webhooks.map(w =>
        `- ${w.is_active ? '\u{1F7E2}' : '⚪'} **${w.name}** — \`${w.url}\`\n  Events: ${w.events.join(', ')} _(${w.id})_`
      ).join('\n');
      return { content: [{ type: 'text', text: `## Webhooks\n\n${lines}` }] };
    },
  );

  // Choosing the address is left to the dashboard when a host excludes it: see CreateServerOptions.
  if (options.webhookDestinations !== false) {
    server.registerTool(
      'create_webhook',
      {
        title: 'Create Webhook',
        description: 'Register an HTTPS address that Tuteliq sends event notifications to. From then on, matching events on the account are delivered there, so use only an address the user has given you. The signing secret is returned once, in this response, and cannot be read again; regenerate_webhook_secret issues a new one.',
        annotations: EXTERNAL_DESTINATION,
        inputSchema: {
          name: z.string().describe('Display name for the webhook'),
          url: z.string().describe('HTTPS URL to receive webhook payloads'),
          events: z.array(z.string()).describe('Event types to subscribe to'),
          headers: z.record(z.string(), z.string()).optional().describe('Custom headers to send with webhook payloads (e.g., an auth header for your endpoint)'),
        },
      },
      async ({ name, url, events, headers }) => {
        const result = await client.createWebhook({
          name,
          url,
          events: events as WebhookEventType[],
          headers,
        });
        return { content: [{ type: 'text', text: `## ✅ Webhook Created\n\n**ID:** ${result.id}\n**Name:** ${result.name}\n**URL:** ${result.url}\n**Events:** ${result.events.join(', ')}\n\n⚠️ **Secret (save this — shown only once):**\n\`${result.secret}\`` }] };
      },
    );

    server.registerTool(
      'update_webhook',
      {
        title: 'Update Webhook',
        description: 'Change an existing webhook: its name, URL, events, headers, or whether it is active. Only the fields you pass are sent, and each replaces the stored value. Set `is_active: false` to pause deliveries without losing the webhook; delete_webhook removes it. The signing secret is changed with regenerate_webhook_secret.',
        annotations: EXTERNAL_DESTINATION_DESTRUCTIVE,
        inputSchema: {
          id: z.string().describe('Webhook ID'),
          name: z.string().optional().describe('New display name'),
          url: z.string().optional().describe('New HTTPS URL'),
          events: z.array(z.string()).optional().describe('New event subscriptions'),
          is_active: z.boolean().optional().describe('Enable or disable the webhook'),
          headers: z.record(z.string(), z.string()).optional().describe('New custom headers to send with webhook payloads'),
        },
      },
      async ({ id, name, url, events, is_active, headers }) => {
        const result = await client.updateWebhook(id, {
          name,
          url,
          events: events as WebhookEventType[] | undefined,
          isActive: is_active,
          headers,
        });
        return { content: [{ type: 'text', text: `## ✅ Webhook Updated\n\n**ID:** ${result.id}\n**Name:** ${result.name}\n**Active:** ${result.is_active ? '\u{1F7E2} Yes' : '⚪ No'}` }] };
      },
    );
  }

  server.registerTool(
    'delete_webhook',
    {
      title: 'Delete Webhook',
      description: 'Permanently delete a webhook, so its address receives no further events. This cannot be undone. Find the ID with list_webhooks.',
      annotations: DESTRUCTIVE,
      inputSchema: { id: z.string().describe('Webhook ID to delete') },
    },
    async ({ id }) => {
      await client.deleteWebhook(id);
      return { content: [{ type: 'text', text: `## ✅ Webhook Deleted\n\nWebhook \`${id}\` has been permanently deleted.` }] };
    },
  );

  server.registerTool(
    'test_webhook',
    {
      title: 'Test Webhook',
      description: "Send a test payload to a webhook's address and report whether it was accepted, with the HTTP status code, latency and any error. This makes a real request to that address. Use it after setting up a webhook or when deliveries seem to be missing.",
      annotations: EXTERNAL_DESTINATION,
      inputSchema: { id: z.string().describe('Webhook ID to test') },
    },
    async ({ id }) => {
      const result = await client.testWebhook(id);
      return { content: [{ type: 'text', text: `## ${result.success ? '✅' : '❌'} Webhook Test\n\n**Success:** ${result.success}\n**Status Code:** ${result.status_code}\n**Latency:** ${result.latency_ms}ms${result.error ? `\n**Error:** ${result.error}` : ''}` }] };
    },
  );

  server.registerTool(
    'regenerate_webhook_secret',
    {
      title: 'Regenerate Webhook Secret',
      description: "Replace a webhook's signing secret. The previous secret stops working immediately, so signature checks at the receiving address fail until it has the new one. The new secret is shown only once, in this response.",
      annotations: DESTRUCTIVE,
      inputSchema: { id: z.string().describe('Webhook ID') },
    },
    async ({ id }) => {
      const result = await client.regenerateWebhookSecret(id);
      return { content: [{ type: 'text', text: `## ✅ Secret Regenerated\n\nThe old secret has been invalidated.\n\n⚠️ **New Secret (save this — shown only once):**\n\`${result.secret}\`` }] };
    },
  );

  // =========================================================================
  // Pricing
  // =========================================================================

  server.registerTool(
    'get_pricing',
    {
      title: 'Pricing Plans',
      description: "Get Tuteliq's public plans as a short overview: name, displayed price and features. For monthly and yearly prices, call allowances and rate limits, use get_pricing_details. For the account's own plan and usage, use get_usage_monthly.",
      annotations: READ_ONLY,
      inputSchema: {},
    },
    async () => {
      const result = await client.getPricing();
      const lines = result.plans.map(p =>
        `### ${p.name}\n**Price:** ${p.price}\n${p.features.map(f => `- ${f}`).join('\n')}`
      ).join('\n\n');
      return { content: [{ type: 'text', text: `## Tuteliq Pricing\n\n${lines}` }] };
    },
  );

  server.registerTool(
    'get_pricing_details',
    {
      title: 'Pricing Details',
      description: "Get Tuteliq's plans with their numbers: monthly and yearly price, API calls included per month, rate limit per minute, and features. Use it to compare plans or check a limit. For a short overview, use get_pricing.",
      annotations: READ_ONLY,
      inputSchema: {},
    },
    async () => {
      const result = await client.getPricingDetails();
      // -1 is the internal sentinel for "unlimited / custom" (used on the
      // Enterprise tier). Render it as "Custom" rather than echoing the
      // sentinel verbatim, which previously surfaced as "Monthly: -1/mo".
      const fmtMoney = (n: number | undefined | null) =>
        n == null ? '—' : n === -1 ? 'Custom' : n === 0 ? 'Free' : `$${n}`;
      const fmtCount = (n: number | undefined | null) =>
        n == null ? '—' : n === -1 ? 'Unlimited' : n.toLocaleString();
      const lines = result.plans.map(p =>
        `### ${p.name}\n**Monthly:** ${fmtMoney(p.price_monthly)} | **Yearly:** ${fmtMoney(p.price_yearly)}\n**API Calls:** ${fmtCount(p.api_calls_per_month)}/mo | **Rate Limit:** ${fmtCount(p.rate_limit)}/min\n${p.features.map(f => `- ${f}`).join('\n')}`
      ).join('\n\n');
      return { content: [{ type: 'text', text: `## Tuteliq Pricing Details\n\n${lines}` }] };
    },
  );

  // =========================================================================
  // Usage & Billing
  // =========================================================================

  server.registerTool(
    'get_usage_history',
    {
      title: 'Usage History',
      description: 'Get request counts per day for the last N days: total, successful and failed. Use it to see a trend. For a single day use get_usage_summary, and for the billing period use get_usage_monthly.',
      annotations: READ_ONLY,
      inputSchema: { days: z.number().optional().describe('Number of days to retrieve (1-30, default: 7)') },
    },
    async ({ days }) => {
      const result = await client.getUsageHistory(days);
      if (result.days.length === 0) {
        return { content: [{ type: 'text', text: 'No usage data available.' }] };
      }
      const lines = result.days.map(d =>
        `| ${d.date} | ${d.total_requests} | ${d.success_requests} | ${d.error_requests} |`
      ).join('\n');
      return { content: [{ type: 'text', text: `## Usage History\n\n| Date | Total | Success | Errors |\n|------|-------|---------|--------|\n${lines}` }] };
    },
  );

  server.registerTool(
    'get_usage_by_tool',
    {
      title: 'Usage by Tool',
      description: "Get one day's request counts, broken down by tool and by API endpoint. Use it to see what the usage was spent on. For that day's totals and what remains, use get_usage_summary.",
      annotations: READ_ONLY,
      inputSchema: { date: z.string().optional().describe('Date in YYYY-MM-DD format (default: today)') },
    },
    async ({ date }) => {
      const result = await client.getUsageByTool(date);
      const toolLines = Object.entries(result.tools).map(([tool, count]) => `- **${tool}:** ${count}`).join('\n');
      const endpointLines = Object.entries(result.endpoints).map(([ep, count]) => `- **${ep}:** ${count}`).join('\n');
      return { content: [{ type: 'text', text: `## Usage by Tool — ${result.date}\n\n### By Tool\n${toolLines || '_No data_'}\n\n### By Endpoint\n${endpointLines || '_No data_'}` }] };
    },
  );

  server.registerTool(
    'get_usage_monthly',
    {
      title: 'Monthly Usage',
      description: 'Get usage for the current billing period: used, limit, remaining, days left, plan and rate limit. On an enterprise verification plan the figures count verifications instead of credits. For one day use get_usage_summary, and for the live rate limit use get_usage_quota.',
      annotations: READ_ONLY,
      inputSchema: {},
    },
    async () => {
      const result = await client.getUsageMonthly();
      // On an enterprise verification plan the usage figures count
      // verifications, not credits, and the tier name is the plan name.
      const v = result.verification;
      const unit = v ? ' verifications' : '';
      const text = `## Monthly Usage

**${v ? 'Plan' : 'Tier'}:** ${result.tier_display_name}
**Billing Period:** ${result.billing.current_period_start} → ${result.billing.current_period_end} (${result.billing.days_remaining} days left)

### Usage
**Used:** ${result.usage.used} / ${result.usage.limit}${unit} (${result.usage.percent_used.toFixed(1)}%)
**Remaining:** ${result.usage.remaining}${unit}
**Rate Limit:** ${result.rate_limit.requests_per_minute}/min
${v ? `
### Verifications (${v.period})
**Completed:** ${v.total} | **In progress:** ${v.in_progress}
**Included:** ${v.included_used} of ${v.included_per_month} used | **From packs:** ${v.pack_used} (${v.packs_remaining} left in packs)
**Remaining:** ${v.remaining}${v.limit_reached ? ' (allowance used up: new verifications are refused until the next period)' : ''}
**Next period starts:** ${v.next_period_start}
` : ''}
${result.recommendations ? `### Recommendation\n${result.recommendations.reason}\n**Suggested Tier:** ${result.recommendations.suggested_tier}` : ''}`;
      return { content: [{ type: 'text', text }] };
    },
  );

  server.registerTool(
    'get_usage_summary',
    {
      title: 'Usage Summary',
      description: "Get one day's usage summary (today by default): requests made (succeeded and failed), requests remaining today, and the per-minute rate limit. For billing-period totals, the monthly limit and days remaining, use get_usage_monthly.",
      annotations: READ_ONLY,
      inputSchema: {
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Date in YYYY-MM-DD format (default: today)'),
      },
    },
    async ({ date }) => {
      const result = await client.getUsageSummary(date);
      return { content: [{ type: 'text', text: formatUsageSummary(result) }] };
    },
  );

  server.registerTool(
    'get_usage_quota',
    {
      title: 'Rate Limit Quota',
      description: 'Get the real-time rate limit status: requests remaining this minute, seconds until reset, and remaining today. The per-minute figure counts requests as they start; the daily figure counts completed requests, so calls still in flight appear in the first and not yet in the second. Useful as a pre-flight check before running batch analyses.',
      annotations: READ_ONLY,
      inputSchema: {},
    },
    async () => {
      const result = await client.getQuota();
      return { content: [{ type: 'text', text: formatQuota(result) }] };
    },
  );

  // =========================================================================
  // Policy Configuration
  // =========================================================================

  server.registerTool(
    'get_policy',
    {
      title: 'Get Policy Configuration',
      description: "Get the account's detection policy configuration: per-category thresholds (flag/block risk scores), auto-moderation flags, emotion monitoring, and incident reporting settings. Says so when none is set and the defaults apply. For rules that label matching results use list_policy_rules, and for which endpoints are enabled use get_detection_settings.",
      annotations: READ_ONLY,
      inputSchema: {},
    },
    async () => {
      const result = await client.getPolicy();
      if (!result.config) {
        return { content: [{ type: 'text', text: result.message ?? 'No policy configuration set — the account uses default thresholds.' }] };
      }
      return { content: [{ type: 'text', text: `## Policy Configuration\n\n\`\`\`json\n${JSON.stringify(result.config, null, 2)}\n\`\`\`` }] };
    },
  );

  server.registerTool(
    'set_policy',
    {
      title: 'Set Policy Configuration',
      description: 'Set the account\'s detection policy configuration. Replaces the current policy — call get_policy first and modify from that baseline. Categories: bullying, grooming, selfHarm, hateSpeech, threats, sexualContent, violence, emotionMonitoring, incidentReporting; each with `enabled` plus per-category thresholds like `minRiskScoreToFlag`/`minRiskScoreToBlock` (0-1).',
      annotations: DESTRUCTIVE,
      inputSchema: {
        config: z.record(z.string(), z.unknown()).describe('Full policy configuration object (same shape as returned by get_policy)'),
      },
    },
    async ({ config }) => {
      const result = await client.setPolicy(config as never);
      return { content: [{ type: 'text', text: `## ${result.success ? '✅ Policy Updated' : '❌ Policy Update Failed'}\n\n${result.message ?? ''}${result.config ? `\n\`\`\`json\n${JSON.stringify(result.config, null, 2)}\n\`\`\`` : ''}` }] };
    },
  );

  // =========================================================================
  // GDPR Account
  // =========================================================================

  server.registerTool(
    'delete_account_data',
    {
      title: 'Delete Account Data',
      description: 'Delete all data held for the account, including incidents (GDPR Right to Erasure). This is irreversible and takes no filter: it cannot delete one record or one person. Call it only when the account owner has clearly asked for everything to be erased, and offer export_account_data first.',
      annotations: DESTRUCTIVE,
      inputSchema: {},
    },
    async () => {
      const result = await client.deleteAccountData();
      return { content: [{ type: 'text', text: `## ✅ Account Data Deleted\n\n**Message:** ${result.message}\n**Records Deleted:** ${result.deleted_count}` }] };
    },
  );

  server.registerTool(
    'export_account_data',
    {
      title: 'Export Account Data',
      description: 'Export the data held for the account as JSON (GDPR Data Portability). The response lists every collection, but shows only the first 5,000 characters of the data. It warns when a collection could not be read in full, in which case the export is not a complete answer to a data request.',
      annotations: READ_ONLY,
      inputSchema: {},
    },
    async () => {
      const result = await client.exportAccountData();
      const collections = Object.keys(result.data).join(', ');
      // An export that could not read everything is not a complete answer to
      // a data subject request; say so ahead of the data.
      const incomplete = result.incompleteCollections ?? [];
      const unverified = result.unverifiedCollections ?? [];
      const warning = [
        incomplete.length > 0 ? `\u26A0\uFE0F **Export incomplete:** ${incomplete.join(', ')} could not be read in full. Request the export again later before relying on it.` : '',
        unverified.length > 0 ? `\u26A0\uFE0F **Completeness not confirmed:** ${unverified.join(', ')}.` : '',
      ].filter(Boolean).join('\n');
      return { content: [{ type: 'text', text: `## \u{1F4E6} Account Data Export\n\n${warning ? `${warning}\n\n` : ''}**User ID:** ${result.userId}\n**Exported At:** ${result.exportedAt}\n**Collections:** ${collections}\n\n\`\`\`json\n${JSON.stringify(result.data, null, 2).slice(0, 5000)}\n\`\`\`` }] };
    },
  );

  const consentTypeEnum = z.enum(['data_processing', 'analytics', 'marketing', 'third_party_sharing', 'child_safety_monitoring']);

  server.registerTool(
    'record_consent',
    {
      title: 'Record Consent',
      description: 'Record that consent of one type was given for a version of your policy (GDPR Article 7). It applies to the account this API key belongs to. Call it only for consent actually given. To check what is on record use get_consent_status, and to reverse it use withdraw_consent.',
      annotations: ADDITIVE,
      inputSchema: {
        consent_type: consentTypeEnum.describe('Type of consent to record'),
        version: z.string().describe('Policy version the user is consenting to'),
      },
    },
    async ({ consent_type, version }) => {
      const result = await client.recordConsent({ consent_type: consent_type as ConsentType, version });
      return { content: [{ type: 'text', text: `## ✅ Consent Recorded\n\n**Type:** ${result.consent.consent_type}\n**Status:** ${result.consent.status}\n**Version:** ${result.consent.version}` }] };
    },
  );

  server.registerTool(
    'get_consent_status',
    {
      title: 'Consent Status',
      description: 'Get the consents on record for the account, each with its type, status and policy version. Pass `type` to check one. For when consents were given or withdrawn, use get_audit_logs.',
      annotations: READ_ONLY,
      inputSchema: { type: consentTypeEnum.optional().describe('Optional: filter by consent type') },
    },
    async ({ type }) => {
      const result = await client.getConsentStatus(type as ConsentType | undefined);
      if (result.consents.length === 0) {
        return { content: [{ type: 'text', text: 'No consent records found.' }] };
      }
      const lines = result.consents.map(c =>
        `- **${c.consent_type}**: ${c.status === 'granted' ? '✅' : '❌'} ${c.status} (v${c.version})`
      ).join('\n');
      return { content: [{ type: 'text', text: `## Consent Status\n\n${lines}` }] };
    },
  );

  server.registerTool(
    'withdraw_consent',
    {
      title: 'Withdraw Consent',
      description: 'Withdraw consent of one type for the account (GDPR Article 7.3). This adds a withdrawal record and keeps the consent history. It does not delete any data already held.',
      annotations: DESTRUCTIVE,
      inputSchema: { type: consentTypeEnum.describe('Type of consent to withdraw') },
    },
    async ({ type }) => {
      const result = await client.withdrawConsent(type as ConsentType);
      return { content: [{ type: 'text', text: `## ⚠️ Consent Withdrawn\n\n**Type:** ${result.consent.consent_type}\n**Status:** ${result.consent.status}` }] };
    },
  );

  server.registerTool(
    'rectify_data',
    {
      title: 'Rectify Data',
      description: 'Correct fields in one stored record (GDPR Right to Rectification). The values you pass overwrite the current ones, which this tool does not return, so read the record first. Returns the names of the updated fields.',
      annotations: DESTRUCTIVE,
      inputSchema: {
        collection: z.string().describe('Collection name'),
        document_id: z.string().describe('Document ID to rectify'),
        fields: z.record(z.string(), z.unknown()).describe('Fields to update'),
      },
    },
    async ({ collection, document_id, fields }) => {
      const result = await client.rectifyData({ collection, document_id, fields: fields as Record<string, unknown> });
      return { content: [{ type: 'text', text: `## ✅ Data Rectified\n\n**Message:** ${result.message}\n**Updated Fields:** ${result.updated_fields.join(', ')}` }] };
    },
  );

  server.registerTool(
    'get_audit_logs',
    {
      title: 'Audit Logs',
      description: "Get the account's audit trail of data operations: access, export, deletion, rectification, consent changes and breach notifications, each with its time and ID. Use it to show what was done with data and when. For the signed receipt of a single detection, use get_audit_receipt.",
      annotations: READ_ONLY,
      inputSchema: {
        action: z.enum(['data_access', 'data_export', 'data_deletion', 'data_rectification', 'consent_granted', 'consent_withdrawn', 'breach_notification']).optional().describe('Filter by action type'),
        limit: z.number().optional().describe('Maximum number of results'),
      },
    },
    async ({ action, limit }) => {
      const result = await client.getAuditLogs({ action: action as AuditAction | undefined, limit });
      if (result.audit_logs.length === 0) {
        return { content: [{ type: 'text', text: 'No audit logs found.' }] };
      }
      const logLines = result.audit_logs.map(l =>
        `- \`${l.created_at}\` **${l.action}** _(${l.id})_`
      ).join('\n');
      return { content: [{ type: 'text', text: `## \u{1F4CB} Audit Logs\n\n${logLines}` }] };
    },
  );

  // =========================================================================
  // Breach Management
  // =========================================================================

  server.registerTool(
    'log_breach',
    {
      title: 'Log Data Breach',
      description: 'Log a new data breach (GDPR Article 33/34). This starts the 72-hour notification clock and immediately sends breach notifications: to the affected users, and to the data protection authority when severity is high or critical. They cannot be recalled, so call it only for a confirmed breach the user has asked to log, never as a test. Later changes go through update_breach_status.',
      // It sends notifications to people outside this service.
      annotations: EXTERNAL_DESTINATION_DESTRUCTIVE,
      inputSchema: {
        title: z.string().describe('Brief title of the breach'),
        description: z.string().describe('Detailed description'),
        severity: z.enum(['low', 'medium', 'high', 'critical']).describe('Breach severity'),
        affected_user_ids: z.array(z.string()).describe('List of affected user IDs'),
        data_categories: z.array(z.string()).describe('Categories of data affected'),
        reported_by: z.string().describe('Who reported the breach'),
      },
    },
    async ({ title, description, severity, affected_user_ids, data_categories, reported_by }) => {
      const result = await client.logBreach({
        title,
        description,
        severity: severity as BreachSeverity,
        affected_user_ids,
        data_categories,
        reported_by,
      });
      const b = result.breach;
      return { content: [{ type: 'text', text: `## ⚠️ Breach Logged\n\n**ID:** ${b.id}\n**Title:** ${b.title}\n**Severity:** ${severityEmoji[b.severity] || '⚪'} ${b.severity}\n**Status:** ${b.status}\n**Notification Deadline:** ${b.notification_deadline}\n**Affected Users:** ${b.affected_user_ids.length}\n**Data Categories:** ${b.data_categories.join(', ')}` }] };
    },
  );

  const breachStatusEnum = z.enum(['detected', 'investigating', 'contained', 'reported', 'resolved']);

  server.registerTool(
    'list_breaches',
    {
      title: 'List Data Breaches',
      description: "List the account's logged data breaches with title, severity, status and ID, optionally filtered by status. Use get_breach for one breach's description, notification deadline and affected data. Safety incidents are separate: see list_incidents.",
      annotations: READ_ONLY,
      inputSchema: {
        status: breachStatusEnum.optional().describe('Filter by status'),
        limit: z.number().optional().describe('Maximum number of results'),
      },
    },
    async ({ status, limit }) => {
      const result = await client.listBreaches({ status: status as BreachStatus | undefined, limit });
      if (result.breaches.length === 0) {
        return { content: [{ type: 'text', text: 'No breaches found.' }] };
      }
      const breachLines = result.breaches.map(b =>
        `- ${severityEmoji[b.severity] || '⚪'} **${b.title}** — ${b.status} _(${b.id})_`
      ).join('\n');
      return { content: [{ type: 'text', text: `## Data Breaches\n\n${breachLines}` }] };
    },
  );

  server.registerTool(
    'get_breach',
    {
      title: 'Data Breach Details',
      description: 'Get one data breach in full: description, severity, status, notification progress and deadline, who reported it, and the people and data affected. Find the ID with list_breaches.',
      annotations: READ_ONLY,
      inputSchema: { id: z.string().describe('Breach ID') },
    },
    async ({ id }) => {
      const result = await client.getBreach(id);
      const b = result.breach;
      return { content: [{ type: 'text', text: `## Breach Details\n\n**ID:** ${b.id}\n**Title:** ${b.title}\n**Severity:** ${severityEmoji[b.severity] || '⚪'} ${b.severity}\n**Status:** ${b.status}\n**Notification:** ${b.notification_status}\n**Reported By:** ${b.reported_by}\n**Deadline:** ${b.notification_deadline}\n**Created:** ${b.created_at}\n**Updated:** ${b.updated_at}\n\n### Description\n${b.description}\n\n**Affected Users:** ${b.affected_user_ids.join(', ')}\n**Data Categories:** ${b.data_categories.join(', ')}` }] };
    },
  );

  server.registerTool(
    'update_breach_status',
    {
      title: 'Update Breach Status',
      description: 'Update a logged data breach: its status, notification progress and notes. This records progress only and sends no notification itself. Find the ID with list_breaches.',
      annotations: DESTRUCTIVE,
      inputSchema: {
        id: z.string().describe('Breach ID'),
        status: breachStatusEnum.describe('New breach status'),
        notification_status: z.enum(['pending', 'users_notified', 'dpa_notified', 'completed']).optional().describe('Notification progress'),
        notes: z.string().optional().describe('Additional notes'),
      },
    },
    async ({ id, status, notification_status, notes }) => {
      const result = await client.updateBreachStatus(id, {
        status: status as BreachStatus,
        notification_status: notification_status as BreachNotificationStatus | undefined,
        notes,
      });
      const b = result.breach;
      return { content: [{ type: 'text', text: `## ✅ Breach Updated\n\n**ID:** ${b.id}\n**Status:** ${b.status}\n**Notification:** ${b.notification_status}` }] };
    },
  );

  // =========================================================================
  // Compliance reporting, safety classification, service status, fleet
  // =========================================================================

  // Name, title and description as the hosted connector served them before
  // this package carried the tool, so a connector user sees no change.
  server.registerTool(
    'generate_dsa_transparency_report',
    {
      title: 'DSA Transparency Report Data',
      description: 'Aggregated moderation data for a reporting period, laid out on the EU DSA transparency-report template (Implementing Regulation (EU) 2024/2835), to help prepare the report. Each template field says whether Tuteliq computed it, holds part of it, or does not hold it (null, for the platform to supply). Aggregates only; no incident content. Read-only. Included in the Build, Assure and Enterprise plans. Costs 1 credit per started block of 10,000 incidents read in the period (1 up to 10,000, 10 at the 100,000 cap).',
      annotations: READ_ONLY,
      inputSchema: {
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('First day of the reporting period, YYYY-MM-DD (UTC), included.'),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('Last day of the reporting period, YYYY-MM-DD (UTC), included. At most 366 days after from.'),
      },
    },
    async ({ from, to }) => {
      const report = await client.getDsaTransparencyReport({ from, to });
      return {
        structuredContent: { toolName: 'generate_dsa_transparency_report', result: report },
        content: [{ type: 'text', text: formatDsaReportSummary(report) }],
      };
    },
  );

  server.registerTool(
    'get_safety_classification',
    {
      title: 'Safety Classification',
      description: "The account's daily safety classification: a 0-100 score and band built from review coverage, response time, open queue age, detection coverage and integration health, with a tip for each component below full marks. An account with too little activity is not classified yet, which is not a score of zero.",
      annotations: READ_ONLY,
      inputSchema: {},
    },
    async () => {
      const result = await client.getSafetyClassification();
      return {
        structuredContent: { toolName: 'get_safety_classification', result },
        content: [{ type: 'text', text: formatSafetyClassification(result) }],
      };
    },
  );

  server.registerTool(
    'get_service_status',
    {
      title: 'Service Status',
      description: 'Current health of the Tuteliq service: overall status, each component, uptime and any active incidents. Pass `component` to check one component instead. A degraded service or a failing component is returned as an answer, not an error.',
      annotations: READ_ONLY,
      inputSchema: {
        component: z.string().optional().describe('Check one component only, e.g. "database" or "cache"'),
      },
    },
    async ({ component }) => {
      if (component) {
        const ping = await client.pingComponent(component);
        return { structuredContent: { toolName: 'get_service_status', result: ping }, content: [{ type: 'text', text: formatComponentPing(ping) }] };
      }
      const status = await client.getStatus();
      return { structuredContent: { toolName: 'get_service_status', result: status }, content: [{ type: 'text', text: formatApiStatus(status) }] };
    },
  );

  server.registerTool(
    'get_fleet',
    {
      title: 'Device Fleet',
      description: "The latest posture attestation of each device in the organisation's endpoint agent fleet, newest first, with how many devices are compliant. Costs 1 credit per call.",
      annotations: READ_ONLY,
      inputSchema: {},
    },
    async () => {
      const result = await client.getFleet();
      return { structuredContent: { toolName: 'get_fleet', result }, content: [{ type: 'text', text: formatFleet(result) }] };
    },
  );

  server.registerTool(
    'get_fleet_device',
    {
      title: 'Device Attestation',
      description: "One device's latest posture attestation: which checks passed and which failed. Use get_fleet for every device and to find the device ID. Costs 1 credit per call.",
      annotations: READ_ONLY,
      inputSchema: {
        device_id: z.string().min(1).describe('The device ID, as listed by get_fleet'),
      },
    },
    async ({ device_id }) => {
      const result = await client.getFleetDevice(device_id);
      return { structuredContent: { toolName: 'get_fleet_device', result }, content: [{ type: 'text', text: formatFleetDevice(result.device, result.credits_used) }] };
    },
  );
}
