/**
 * The toolsets a client can load instead of every tool. Each tool is in
 * exactly one, which a test checks, so a new tool has to be placed here.
 *
 * A toolset is the client's choice of what to load. A `ToolGroup` in
 * `CreateServerOptions.exclude` is the host's decision of what not to offer,
 * and it wins over any toolset.
 */
export const TOOLSETS = {
  detection: [
    'detect_bullying', 'detect_grooming', 'detect_unsafe', 'analyze', 'detect_nickname',
    'detect_social_engineering', 'detect_app_fraud', 'detect_romance_scam', 'detect_mule_recruitment',
    'detect_gambling_harm', 'detect_coercive_control', 'detect_vulnerability_exploitation',
    'detect_radicalisation', 'detect_distress_signals', 'detect_tfgbv',
    'analyze_voice', 'analyze_image', 'analyze_video', 'analyze_document', 'analyze_emotions',
    'detect_synthetic_text', 'detect_synthetic_image', 'detect_synthetic_audio', 'detect_synthetic_video',
    'analyse_multi', 'batch_analyze', 'get_action_plan', 'generate_report',
  ],
  moderation: [
    'moderation_queue', 'list_incidents', 'get_incident', 'review_incident', 'batch_review_incidents',
    'get_incidents_overview', 'get_incident_trends', 'get_safety_classification',
    'get_policy', 'set_policy',
    'list_policy_rules', 'get_policy_rule', 'create_policy_rule', 'update_policy_rule', 'delete_policy_rule', 'evaluate_policy_rules',
    'get_detection_settings', 'update_detection_settings', 'reset_detection_settings',
    'get_intelligence_trends', 'get_emerging_threats', 'get_weekly_digest', 'get_risk_trends',
  ],
  compliance: [
    'get_audit_logs', 'get_audit_receipt', 'generate_dsa_transparency_report',
    'record_consent', 'get_consent_status', 'withdraw_consent',
    'export_account_data', 'rectify_data', 'delete_account_data',
    'log_breach', 'list_breaches', 'get_breach', 'update_breach_status',
    'register_encryption_key', 'get_encryption_key', 'revoke_encryption_key',
  ],
  account: [
    'list_webhooks', 'create_webhook', 'update_webhook', 'delete_webhook', 'test_webhook', 'regenerate_webhook_secret',
    'get_usage_summary', 'get_usage_quota', 'get_usage_history', 'get_usage_by_tool', 'get_usage_monthly',
    'get_pricing', 'get_pricing_details', 'get_service_status', 'get_fleet', 'get_fleet_device',
  ],
  verification: [
    'create_verification_session', 'get_verification_session', 'get_verification_config', 'cancel_verification_session',
  ],
} as const satisfies Record<string, readonly string[]>;

export type Toolset = keyof typeof TOOLSETS;

export const TOOLSET_NAMES = Object.keys(TOOLSETS) as Toolset[];

const isToolset = (name: string): name is Toolset => (TOOLSET_NAMES as string[]).includes(name);

/**
 * Reads a comma-separated list, as in `TUTELIQ_TOOLSETS`. Empty or unset means
 * every tool. An unknown name throws: ignoring it would start a server without
 * tools the person asked for, and say nothing.
 */
export function parseToolsets(value: string | undefined): Toolset[] | undefined {
  const names = [...new Set((value ?? '').split(',').map((n) => n.trim()).filter(Boolean))];
  if (names.length === 0) return undefined;
  const parsed = names.map((name) => {
    const known = name.toLowerCase();
    if (!isToolset(known)) throw new Error(`Unknown toolset "${name}". Use any of: ${TOOLSET_NAMES.join(', ')}.`);
    return known;
  });
  return [...new Set(parsed)];
}

/** Says what is loaded: a tool description may name a tool of another toolset. */
export function toolsetInstructions(loaded: readonly Toolset[]): string {
  const missing = TOOLSET_NAMES.filter((n) => !loaded.includes(n));
  return `Loaded toolsets: ${loaded.join(', ')}.`
    + (missing.length ? ` Not loaded: ${missing.join(', ')}. A description may mention a tool from one of these; it cannot be called here.` : '');
}
