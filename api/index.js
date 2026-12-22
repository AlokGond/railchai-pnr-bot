export default function handler(req, res) {
  res.status(200).json({
    ok: true,
    service: 'railchai-pnr-bot',
    message: 'Always-on Telegram bot for live PNR status. Message the bot on Telegram to check a PNR.',
    health: '/api/health',
  })
}
