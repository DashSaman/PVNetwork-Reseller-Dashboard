export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { initializeInboundGrantRecovery } = await import('./lib/inbound-revocation');
    initializeInboundGrantRecovery();
    const { initializeCustomerRenewal } = await import('./lib/auto-renewal');
    initializeCustomerRenewal();
    const { initializePoolMonitor } = await import('./lib/pool-monitor');
    initializePoolMonitor();
    const { initializeEventWebhooks } = await import('./lib/event-webhooks');
    initializeEventWebhooks();
  }
}
