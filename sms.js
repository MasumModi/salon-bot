const twilio = require('twilio');
const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);

async function sendConfirmation({ name, phone, service, dateTime }) {
  const date = new Date(dateTime);
  const dateStr = date.toLocaleDateString('en-CA', {
    weekday: 'long', month: 'long', day: 'numeric'
  });
  const timeStr = date.toLocaleTimeString('en-CA', {
    hour: 'numeric', minute: '2-digit'
  });

  // Text to customer
  await client.messages.create({
    body: `Hi ${name}! 💈 Your ${service} at The Barber Shop is confirmed for ${dateStr} at ${timeStr}. Reply CANCEL to cancel. See you soon!`,
    from: process.env.TWILIO_PHONE_NUMBER,
    to: phone,
  });

  // Notify salon owner
  await client.messages.create({
    body: `📅 New booking!\nCustomer: ${name}\nService: ${service}\nDate: ${dateStr} at ${timeStr}\nPhone: ${phone}`,
    from: process.env.TWILIO_PHONE_NUMBER,
    to: process.env.OWNER_PHONE_NUMBER,
  });
}

module.exports = { sendConfirmation };
