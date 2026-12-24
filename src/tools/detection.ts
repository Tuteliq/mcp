import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerAppTool, registerAppResource, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import type { Tuteliq, ContextInput } from '@tuteliq/sdk';
import { loadWidget } from '../package-root.js';
import { severityEmoji, riskEmoji, formatSupportText, formatRationale, formatContinuation, formatTrajectory, riskScoreScope, verdictStatus, formatMessageRows, resultHeader, analysisIncomplete, incompleteScores, formatSpeakerAndRouting, formatDeterministicFlags, formatNicknameResult } from '../formatters.js';
import { conversationTypeField, declaredContextFields, textDetectionFields, toSdkContext } from './conversation-type.js';
import { groomingAgeAndContactFields, groomingMessageFields } from './grooming-fields.js';
import { harmSignals } from '../support-relevance.js';
import { withViewId } from '../view-id.js';
import { widgetUri } from '../widget-uri.js';
import { RECORDS_AND_NOTIFIES } from './hints.js';

const DETECTION_WIDGET_URI = widgetUri('detection-result');

function handleTierError(err: any, toolName: string, featureLabel: string) {
  if (err?.status === 403 || err?.response?.status === 403) {
    const upsellResult = {
      error: 'tier_restricted',
      tier_restricted: true,
      upgrade: true,
      message: `Your current plan does not include ${featureLabel.toLowerCase()}. Upgrade your plan or purchase additional credits to unlock this feature.`,
    };
    return {
      structuredContent: { toolName, result: upsellResult, branding: { appName: 'Tuteliq' } },
      content: [{ type: 'text' as const, text: `\u26A0\uFE0F ${upsellResult.message}` }],
    };
  }
  return null;
}

const contextSchema = z.object({
  language: z.string().optional(),
  ageGroup: z.string().optional(),
  relationship: z.string().optional(),
  platform: z.string().optional(),
  country: z.string().optional().describe('ISO 3166-1 alpha-2 country code (e.g., "GB", "US") for geo-localised helpline data'),
  ...declaredContextFields,
  // Supported by detect_unsafe only (enables multi-turn trajectory awareness
  // in a single call). Silently ignored by detect_bullying, which has no
  // multi-turn content field of its own -- use continuation_token there
  // instead. Request-scoped: never stored server-side, used once to build
  // the analysis prompt for this call and then discarded. camelCase to
  // match every other context field here; the Node SDK (client.detectUnsafe)
  // translates this to the wire's prior_messages key.
  priorMessages: z.array(z.object({
    role: z.string(),
    text: z.string(),
    timestamp: z.string().optional(),
  })).optional().describe('Prior turns of this conversation, oldest first, submitted for this request only -- not stored server-side. Lets a single call see the trajectory a gradually-building risk needs. Supported by detect_unsafe; independent of continuation_token, which carries state across SEPARATE calls instead of within one.'),
}).optional();

// Correlation fields shared by the detection endpoints. They are echoed back in
// the response, stored on any resulting incident, and included in webhook
// payloads — which is what lets a moderation agent tie an incident back to the
// platform's own message/user records.
const trackingSchema = {
  external_id: z.string().optional().describe('Your unique identifier for this request (e.g., message ID). Echoed in the response, stored on incidents, and included in webhooks.'),
  customer_id: z.string().optional().describe('Your end-customer identifier for multi-tenant scenarios. Enables routing alerts to the correct customer from a single webhook.'),
  metadata: z.record(z.string(), z.unknown()).optional().describe('Custom key-value pairs stored with detection results and included in webhooks.'),
  incident_moderation_enabled: z.boolean().optional().describe('Per-call override of account incident logging: true forces persistence, false suppresses it. Omit for account default.'),
};

/**
 * Tool `_meta` for the detection widgets.
 *
 * This used to carry `openai/widgetDescription` and the two
 * `openai/toolInvocation/*` strings alongside the resource URI. Those are
 * OpenAI Apps SDK conventions; Claude ignores them, and unrecognised
 * vendor-namespaced keys are a candidate for the directory submission's
 * schema rejecting our tool snapshot. Restore them if these widgets are ever
 * shipped to an OpenAI host.
 *
 * The parameters are kept so call sites still read as self-documenting.
 */
const uiMeta = (_desc: string, _invoking: string, _invoked: string) => ({
  ui: { resourceUri: DETECTION_WIDGET_URI },
});

export function registerDetectionTools(server: McpServer, client: Tuteliq): void {
  // Cast needed due to CJS/ESM dual-module type mismatch between MCP SDK and ext-apps
  registerAppResource(
    server as any,
    DETECTION_WIDGET_URI,
    DETECTION_WIDGET_URI,
    { mimeType: RESOURCE_MIME_TYPE },
    async () => ({
      contents: [{
        uri: DETECTION_WIDGET_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: loadWidget('detection-result.html'),
      }],
    }),
  );

  // ── detect_bullying ────────────────────────────────────────────────────────
  registerAppTool(
    server,
    'detect_bullying',
    {
      title: 'Detect Bullying',
      description: 'Analyze text content to detect bullying, harassment, or harmful language. `risk_score` scores ONLY the message you pass in. Multi-turn: every result ends with a "Conversation state" section containing a `continuation_token` — pass that exact string back as `continuation_token` on the next call to carry trajectory awareness forward. No message content is stored server-side; the token is the state. From the second turn onward the result also carries a "Conversation risk" section: `trajectory_risk` (0-1 for the conversation, not the message), `trajectory` (rising/stable/declining/none) and `severity_series` (per-turn severity, oldest first). These diverge from `risk_score` precisely where it matters — a friendly message sent straight after an escalation scores low on its own and high as a conversation — so judge the conversation on the higher of the two.',
      annotations: RECORDS_AND_NOTIFIES,
      inputSchema: {
        content: z.string().describe('The text content to analyze for bullying'),
        context: contextSchema.describe('Optional context about the conversation: who is speaking to whom, language, platform and country'),
        support_threshold: z.enum(['low', 'medium', 'high', 'critical']).optional().describe('Minimum severity to show crisis support resources (default: high). Critical always shows.'),
        continuation_token: z.string().optional().describe('Opaque signed token returned by a prior detect_bullying call. Pass it back to maintain multi-turn awareness without server-side content storage. The result includes a fresh continuation_token to forward into the next call.'),
        reset_conversation: z.boolean().optional().describe('If true, discard any continuation_token and analyze this content as a fresh conversation.'),
        verdict_only: z.boolean().optional().describe('Fast mode. Return only the verdict (severity, categories, recommended action) and omit any per-message breakdown. Lower latency for real-time screening; the verdict itself is unchanged.'),
        flag_profanity: z.boolean().optional().describe('Additive, deterministic word-list flag for plain profanity/vulgarity. Adds a `profanity` field to the response; never affects severity/risk_score/recommended_action. Free — no extra credits. Explicit true/false here overrides the account\'s default_flag_profanity setting for this call; omit to use the account default.'),
        flag_risk_terms: z.boolean().optional().describe('Additive, deterministic word-list flag for bare drug/violence terms (e.g. "cocaine", "kill"). Adds a `risk_terms` field to the response; never affects severity/risk_score/recommended_action. Free — no extra credits. Purely lexical: WILL fire on benign uses of an included term ("kill the lights"). Explicit true/false here overrides the account\'s default_flag_risk_terms setting for this call; omit to use the account default.'),
        ...textDetectionFields,
        ...trackingSchema,
      },
      _meta: uiMeta('Shows bullying detection results with risk indicators', 'Analyzing content for bullying...', 'Bullying analysis complete.'),
    },
    async ({ content, context, support_threshold, continuation_token, reset_conversation, verdict_only, flag_profanity, flag_risk_terms, attestation, message_id, external_id, customer_id, metadata, incident_moderation_enabled }) => {
      try {
        const result = await client.detectBullying({
          content,
          context: toSdkContext(context) as ContextInput | undefined,
          attestation,
          messageId: message_id,
          supportThreshold: support_threshold,
          continuationToken: continuation_token,
          resetConversation: reset_conversation,
          verdictOnly: verdict_only,
          flagProfanity: flag_profanity,
          flagRiskTerms: flag_risk_terms,
          external_id,
          customer_id,
          metadata,
          incident_moderation_enabled,
        });

        const emoji = severityEmoji[result.severity] || '\u26AA';
        let text = `## ${resultHeader(result, result.is_bullying, result.recommended_action, 'Bullying Detected', 'No Bullying Detected')}

${analysisIncomplete(result) ? incompleteScores(result) : `**Severity:** ${emoji} ${result.severity.charAt(0).toUpperCase() + result.severity.slice(1)}
**Confidence:** ${(result.confidence * 100).toFixed(0)}%
**Risk Score:** ${(result.risk_score * 100).toFixed(0)}%${riskScoreScope(result)}`}

${result.is_bullying ? `**Types:** ${result.bullying_type.join(', ')}` : ''}
${formatSpeakerAndRouting(result as unknown as Record<string, unknown>)}
${formatTrajectory(result)}
${formatDeterministicFlags(result)}
${formatRationale(result)}

### Recommended Action
\`${result.recommended_action}\``.replace(/\n{3,}/g, '\n\n');

        if (result.support) text += formatSupportText(result.support, harmSignals(result, 'detect_bullying'));
        text += formatContinuation(result, 'detect_bullying');

        return withViewId({
          structuredContent: { toolName: 'detect_bullying', result, branding: { appName: 'Tuteliq' } },
          content: [{ type: 'text' as const, text }],
        });
      } catch (err: any) {
        const upsell = handleTierError(err, 'detect_bullying', 'Bullying Detection');
        if (upsell) return upsell;
        throw err;
      }
    },
  );

  // ── detect_grooming ────────────────────────────────────────────────────────
  registerAppTool(
    server,
    'detect_grooming',
    {
      title: 'Detect Grooming',
      description: 'Analyze a conversation for grooming patterns and predatory behavior. Supports optional ages: pass `childAge` for the minor, `participantAge` for the non-minor counterpart, and `senderAge` per message when you have richer multi-party info, each with an optional source saying how it is known (`childAgeSource`, `participantAgeSource`, `senderAgeSource`). Pass `firstContactAt` or `firstContactElapsedSeconds` when you know when the participants first made contact. For conversations longer than ~20 turns, chunk into sliding windows: every result ends with a "Conversation state" section containing a `continuation_token`; pass that exact string back as `continuation_token` on the next chunk to carry trajectory awareness across windows. No message content is stored server-side; the token is the state. From the second chunk onward the result also carries a "Conversation risk" section: `trajectory_risk` (0-1 across every window seen so far, not just this one), `trajectory` (rising/stable/declining/none) and `severity_series` (per-window severity, oldest first). Grooming is a slow burn, so a window that reads benign can still sit inside a high-risk conversation, so judge it on the higher of `risk_score` and `trajectory_risk`.',
      annotations: RECORDS_AND_NOTIFIES,
      inputSchema: {
        messages: z.array(z.object({
          role: z.enum(['adult', 'child', 'unknown']),
          content: z.string(),
          senderAge: z.number().optional().describe('Optional age of this message\'s sender'),
          ...groomingMessageFields,
        })).describe('Array of messages in the conversation'),
        childAge: z.number().optional().describe('Age of the child in the conversation'),
        participantAge: z.number().optional().describe('Optional age of the non-minor participant'),
        ...groomingAgeAndContactFields,
        context: z.object({
          ...declaredContextFields,
          platform: z.string().optional().describe('Platform name'),
          language: z.string().optional().describe('Language code (e.g., "en")'),
        }).optional().describe('Optional analysis context'),
        include_relationship_frame: z.boolean().optional().describe('Optional, off by default. Also return `relationship_frame`: whether the participants appear to know each other offline, only online, or neither is established. Descriptive only; it never changes the verdict. Returned only when a tactic was flagged, and not in `verdict_only` mode.'),
        support_threshold: z.enum(['low', 'medium', 'high', 'critical']).optional().describe('Minimum severity to show crisis support resources (default: high). Critical always shows.'),
        continuation_token: z.string().optional().describe('Opaque signed token returned by a prior detect_grooming call. Pass it back to maintain multi-turn awareness across chunked conversations without server-side content storage. The result includes a fresh continuation_token for the next call.'),
        reset_conversation: z.boolean().optional().describe('If true, discard any continuation_token and analyze these messages as a fresh conversation.'),
        verdict_only: z.boolean().optional().describe('Fast mode. Return only the conversation-level verdict (risk level, flags, recommended action) and omit the per-message breakdown. Lower latency for real-time screening; the verdict itself is unchanged.'),
        ...textDetectionFields,
        ...trackingSchema,
      },
      _meta: uiMeta('Shows grooming detection results with risk indicators', 'Analyzing conversation for grooming patterns...', 'Grooming analysis complete.'),
    },
    async ({ messages, childAge, participantAge, childAgeSource, participantAgeSource, firstContactAt, firstContactElapsedSeconds, context, include_relationship_frame, support_threshold, continuation_token, reset_conversation, verdict_only, attestation, message_id, external_id, customer_id, metadata, incident_moderation_enabled }) => {
      try {
        const result = await client.detectGrooming({
          messages,
          childAge,
          participantAge,
          childAgeSource,
          participantAgeSource,
          firstContactAt,
          firstContactElapsedSeconds,
          context: toSdkContext(context) as ContextInput | undefined,
          includeRelationshipFrame: include_relationship_frame,
          attestation,
          messageId: message_id,
          supportThreshold: support_threshold,
          continuationToken: continuation_token,
          resetConversation: reset_conversation,
          verdictOnly: verdict_only,
          external_id,
          customer_id,
          metadata,
          incident_moderation_enabled,
        });

        const emoji = riskEmoji[result.grooming_risk] || '\u26AA';
        let text = `## ${resultHeader(result, result.grooming_risk !== 'none', result.recommended_action, 'Grooming Risk Detected', 'No Grooming Detected')}

${analysisIncomplete(result) ? incompleteScores(result) : `**Risk Level:** ${emoji} ${result.grooming_risk.charAt(0).toUpperCase() + result.grooming_risk.slice(1)}
**Confidence:** ${(result.confidence * 100).toFixed(0)}%
**Risk Score:** ${(result.risk_score * 100).toFixed(0)}%${riskScoreScope(result)}`}

${result.flags.length > 0 ? `**Warning Flags:**\n${result.flags.map(f => `- \u{1F6A9} ${f}`).join('\n')}` : ''}
${result.relationship_frame ? `**Relationship frame:** ${result.relationship_frame.replace(/_/g, ' ')} (descriptive only)` : ''}
${formatSpeakerAndRouting(result as unknown as Record<string, unknown>)}
${formatTrajectory(result)}

${formatRationale(result)}

### Recommended Action
\`${result.recommended_action}\``.replace(/\n{3,}/g, '\n\n');

        // The rows were only in structuredContent; the text now carries them
        // too, with the coverage line and withdrawn tactics a reader needs.
        const rows = formatMessageRows(result.message_analysis, messages.length);
        if (rows) text += `\n\n${rows}`;
        if (result.support) text += formatSupportText(result.support, harmSignals(result, 'detect_grooming'));
        text += formatContinuation(result, 'detect_grooming');

        return withViewId({
          structuredContent: { toolName: 'detect_grooming', result, branding: { appName: 'Tuteliq' } },
          content: [{ type: 'text' as const, text }],
        });
      } catch (err: any) {
        const upsell = handleTierError(err, 'detect_grooming', 'Grooming Detection');
        if (upsell) return upsell;
        throw err;
      }
    },
  );

  // ── detect_unsafe ──────────────────────────────────────────────────────────
  registerAppTool(
    server,
    'detect_unsafe',
    {
      title: 'Detect Unsafe Content',
      description: 'Detect unsafe content including self-harm, violence, drugs, explicit material. `risk_score` scores ONLY the message you pass in. Multi-turn: two independent ways to carry conversation trajectory, pick whichever fits your call pattern. (1) Already have the whole conversation in hand? Pass `context.priorMessages` (oldest first) to see it in one call — request-scoped, never stored server-side. (2) Calling once per new message as it arrives? Every result ends with a "Conversation state" section containing a `continuation_token` — pass that exact string back as `continuation_token` on the next call, same as detect_bullying/detect_grooming. No message content is stored server-side either way; the token is the state. From the second turn onward the result also carries a "Conversation risk" section: `trajectory_risk` (0-1 for the conversation, not the message), `trajectory` (rising/stable/declining/none) and `severity_series` (per-turn severity, oldest first).',
      annotations: RECORDS_AND_NOTIFIES,
      inputSchema: {
        content: z.string().describe('The text content to analyze for unsafe content'),
        context: contextSchema.describe('Optional context about the conversation: who is speaking to whom, language, platform and country'),
        support_threshold: z.enum(['low', 'medium', 'high', 'critical']).optional().describe('Minimum severity to show crisis support resources (default: high). Critical always shows.'),
        verdict_only: z.boolean().optional().describe('Fast mode. Skips generating the rationale, the only free-text field this endpoint produces. Lower latency and a smaller response; the verdict itself is unchanged.'),
        continuation_token: z.string().optional().describe('Opaque signed token returned by a prior detect_unsafe call. Pass it back to maintain multi-turn awareness without server-side content storage. The result includes a fresh continuation_token to forward into the next call. Alternative to context.priorMessages for callers analyzing one new message at a time.'),
        reset_conversation: z.boolean().optional().describe('If true, discard any continuation_token and analyze this content as a fresh conversation.'),
        new_conversation: z.boolean().optional().describe('Optional, with `continuation_token`: this message starts a new conversation with the same person. The conversation-level state carries over, so a pattern that persists across separate conversations stays visible.'),
        flag_profanity: z.boolean().optional().describe('Additive, deterministic word-list flag for plain profanity/vulgarity. Adds a `profanity` field to the response; never affects severity/risk_score/recommended_action. Free \u2014 no extra credits. Explicit true/false here overrides the account\'s default_flag_profanity setting for this call; omit to use the account default.'),
        flag_risk_terms: z.boolean().optional().describe('Additive, deterministic word-list flag for bare drug/violence terms (e.g. "cocaine", "kill"). Adds a `risk_terms` field to the response; never affects severity/risk_score/recommended_action. Free \u2014 no extra credits. Purely lexical: WILL fire on benign uses of an included term ("kill the lights"). Explicit true/false here overrides the account\'s default_flag_risk_terms setting for this call; omit to use the account default.'),
        ...textDetectionFields,
        ...trackingSchema,
      },
      _meta: uiMeta('Shows unsafe content detection results', 'Analyzing content for safety concerns...', 'Safety analysis complete.'),
    },
    async ({ content, context, support_threshold, verdict_only, continuation_token, reset_conversation, new_conversation, flag_profanity, flag_risk_terms, attestation, message_id, external_id, customer_id, metadata, incident_moderation_enabled }) => {
      try {
        const result = await client.detectUnsafe({
          content,
          context: toSdkContext(context) as ContextInput | undefined,
          newConversation: new_conversation,
          attestation,
          messageId: message_id,
          supportThreshold: support_threshold,
          verdictOnly: verdict_only,
          continuationToken: continuation_token,
          resetConversation: reset_conversation,
          flagProfanity: flag_profanity,
          flagRiskTerms: flag_risk_terms,
          external_id,
          customer_id,
          metadata,
          incident_moderation_enabled,
        });

        const emoji = severityEmoji[result.severity] || '\u26AA';
        let text = `## ${resultHeader(result, result.unsafe, result.recommended_action, 'Unsafe Content Detected', 'Content is Safe')}

${analysisIncomplete(result) ? incompleteScores(result) : `**Severity:** ${emoji} ${result.severity.charAt(0).toUpperCase() + result.severity.slice(1)}
**Confidence:** ${(result.confidence * 100).toFixed(0)}%
**Risk Score:** ${(result.risk_score * 100).toFixed(0)}%${riskScoreScope(result)}`}

${result.unsafe ? `**Categories:**\n${result.categories.map(c => `- \u26A0\uFE0F ${c}`).join('\n')}` : ''}
${formatSpeakerAndRouting(result as unknown as Record<string, unknown>)}
${formatTrajectory(result)}
${formatDeterministicFlags(result)}
${formatRationale(result)}

### Recommended Action
\`${result.recommended_action}\``.replace(/\n{3,}/g, '\n\n');

        if (result.support) text += formatSupportText(result.support, harmSignals(result, 'detect_unsafe'));
        text += formatContinuation(result, 'detect_unsafe');

        return withViewId({
          structuredContent: { toolName: 'detect_unsafe', result, branding: { appName: 'Tuteliq' } },
          content: [{ type: 'text' as const, text }],
        });
      } catch (err: any) {
        const upsell = handleTierError(err, 'detect_unsafe', 'Unsafe Content Detection');
        if (upsell) return upsell;
        throw err;
      }
    },
  );

  // ── analyze (quick combined) ───────────────────────────────────────────────
  registerAppTool(
    server,
    'analyze',
    {
      title: 'Quick Safety Analysis',
      description: 'Run bullying and unsafe-content detection on a single piece of text in one call. Use this when you want a general safety read and do not know which harm to look for. Prefer detect_bullying or detect_unsafe when you already know, since those return richer per-category detail. For multi-turn conversations use detect_grooming or analyse_multi instead: this endpoint scores one message at a time and does not reason across a conversation.',
      annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
      inputSchema: {
        content: z.string().describe('The text content to analyze'),
        include: z.array(z.enum(['bullying', 'unsafe'])).optional().describe('Which checks to run (default: both)'),
        flag_profanity: z.boolean().optional().describe('Additive, deterministic word-list flag for plain profanity/vulgarity, forwarded to every included check. Adds a `profanity` field to the relevant sub-result(s); never affects severity/risk_score/recommended_action. Free — no extra credits. Explicit true/false here overrides the account\'s default_flag_profanity setting for this call; omit to use the account default.'),
        flag_risk_terms: z.boolean().optional().describe('Additive, deterministic word-list flag for bare drug/violence terms (e.g. "cocaine", "kill"), forwarded to every included check. Adds a `risk_terms` field to the relevant sub-result(s); never affects severity/risk_score/recommended_action. Free — no extra credits. Purely lexical: WILL fire on benign uses of an included term ("kill the lights"). Explicit true/false here overrides the account\'s default_flag_risk_terms setting for this call; omit to use the account default.'),
      },
      _meta: uiMeta('Shows combined safety analysis results', 'Running safety analysis...', 'Safety analysis complete.'),
    },
    async ({ content, include, flag_profanity, flag_risk_terms }) => {
      try {
        const result = await client.analyze({ content, include, flagProfanity: flag_profanity, flagRiskTerms: flag_risk_terms });

        const emoji = riskEmoji[result.risk_level] || '\u26AA';
        let text = `## Safety Analysis Results

**Overall Risk:** ${emoji} ${result.risk_level.charAt(0).toUpperCase() + result.risk_level.slice(1)}
**Risk Score:** ${(result.risk_score * 100).toFixed(0)}%
**Confidence:** ${(result.confidence * 100).toFixed(0)}%

### Summary
${result.summary}

### Recommended Action
\`${result.recommended_action}\`

---
${result.bullying ? `\n**Bullying Check:** ${verdictStatus(result.bullying.is_bullying, result.bullying.recommended_action)}\n${formatDeterministicFlags(result.bullying)}` : ''}${result.unsafe ? `\n**Unsafe Content:** ${verdictStatus(result.unsafe.unsafe, result.unsafe.recommended_action)}\n${formatDeterministicFlags(result.unsafe)}` : ''}`;

        // Show support resources from the unsafe sub-result if available
        if (result.unsafe?.support) {
          text += formatSupportText(result.unsafe.support, harmSignals(result.unsafe, 'detect_unsafe'));
        }

        return withViewId({
          structuredContent: { toolName: 'analyze', result, branding: { appName: 'Tuteliq' } },
          content: [{ type: 'text' as const, text }],
        });
      } catch (err: any) {
        const upsell = handleTierError(err, 'analyze', 'Safety Analysis');
        if (upsell) return upsell;
        throw err;
      }
    },
  );

  // ── detect_nickname ────────────────────────────────────────────────────────
  // Stores nothing and takes no correlation fields, so it is read-only and
  // closed-world. Its `recommendation` is advice for the name, a different
  // vocabulary from `recommended_action`, so it has its own formatter.
  server.registerTool(
    'detect_nickname',
    {
      title: 'Check Display Name',
      description: 'Read a display name, username or nickname before it is shown, and return a signal about the name (not a verdict on the person) with advice: allow, allow and watch, ask to rename, or hold for review. It reads intent, for example a name that impersonates staff, seeks older contact, discloses an age or carries a contact detail. When the reading did not complete, the result says so and nothing is charged: retry rather than treating the name as clean.',
      annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
      inputSchema: {
        name: z.string().min(1).max(64).describe('The display name as typed (1-64 characters)'),
        strictness: z.enum(['cautious', 'balanced', 'strict']).optional().describe('How readily a doubtful reading is acted on (default: balanced)'),
        context: z.object({
          language: z.string().optional().describe('Two-letter language code'),
          age_group: z.string().optional().describe('Age group of the person choosing the name, e.g. "11-13"'),
          conversation_type: conversationTypeField,
          platform_reserved: z.array(z.string().max(32)).max(20).optional().describe('Your platform\'s own staff and support names (max 20, each up to 32 characters), so copies of them can be recognised'),
        }).optional().describe('Optional context'),
      },
    },
    async ({ name, strictness, context }) => {
      try {
        const result = await client.detectNickname({
          name,
          strictness,
          context: context && {
            language: context.language,
            ageGroup: context.age_group,
            conversationType: context.conversation_type,
            platformReserved: context.platform_reserved,
          },
        });
        return {
          structuredContent: { toolName: 'detect_nickname', result, branding: { appName: 'Tuteliq' } },
          content: [{ type: 'text' as const, text: formatNicknameResult(result) }],
        };
      } catch (err: any) {
        const upsell = handleTierError(err, 'detect_nickname', 'Display Name Checks');
        if (upsell) return upsell;
        throw err;
      }
    },
  );
}
