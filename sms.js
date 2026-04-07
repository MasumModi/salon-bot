const twilio = require('twilio');
const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);

async function sendConfirmation({ name, service, dateTime }) {
  const date = new Date(dateTime);
  const dateStr = date.toLocaleDateString('en-CA', {
    weekday: 'long', month: 'long', day: 'numeric'
  });
  const timeStr = date.toLocaleTimeString('en-CA', {
    hour: 'numeric', minute: '2-digit'
  });

  // Notify salon owner only
  await client.messages.create({
    body: `📅 New booking!\nCustomer: ${name}\nService: ${service}\nDate: ${dateStr} at ${timeStr}`,
    from: process.env.TWILIO_PHONE_NUMBER,
    to: process.env.OWNER_PHONE_NUMBER,
  });
}

module.exports = { sendConfirmation };
