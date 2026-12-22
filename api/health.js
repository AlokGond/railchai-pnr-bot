export default function handler(req, res) {
  res.status(200).json({
    ok: true,
    service: 'railchai-pnr-bot',
    botConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    webhookSecretConfigured: Boolean(process.env.TELEGRAM_WEBHOOK_SECRET),
    time: new Date().toISOString(),
  })
}
