const { google } = require('googleapis');
const path = require('path');
const fs = require('fs');

const keyPath = path.resolve(__dirname, process.env.GOOGLE_SERVICE_ACCOUNT_KEY);

const auth = new google.auth.GoogleAuth({
  keyFile: keyPath,
  scopes: ['https://www.googleapis.com/auth/calendar'],
});

const calendar = google.calendar({ version: 'v3', auth });

// Check if a slot is available
async function isSlotAvailable(dateTime, durationMinutes = 60) {
  const start = new Date(dateTime);
  const end = new Date(start.getTime() + durationMinutes * 60000);

  const events = await calendar.events.list({
    calendarId: process.env.GOOGLE_CALENDAR_ID,
    timeMin: start.toISOString(),
    timeMax: end.toISOString(),
    singleEvents: true,
  });

  return events.data.items.length < 7;
}

// Book an appointment
async function bookAppointment({ name, phone, service, dateTime, stylist }) {
  const start = new Date(dateTime);
  const end = new Date(start.getTime() + 60 * 60000); // 1 hour

  await calendar.events.insert({
    calendarId: process.env.GOOGLE_CALENDAR_ID,
    requestBody: {
      summary: `${service} — ${name}`,
      description: `Customer: ${name}\nPhone: ${phone}\nService: ${service}\nStylist: ${stylist}`,
      start: { dateTime: start.toISOString(), timeZone: 'America/Toronto' },
      end: { dateTime: end.toISOString(), timeZone: 'America/Toronto' },
    },
  });

  return { success: true, start, end };
}

// Get available slots for a given day
async function getAvailableSlots(date) {
  const dayStart = new Date(date);
  dayStart.setHours(9, 0, 0, 0);
  const dayEnd = new Date(date);
  dayEnd.setHours(19, 0, 0, 0);

  const events = await calendar.events.list({
    calendarId: process.env.GOOGLE_CALENDAR_ID,
    timeMin: dayStart.toISOString(),
    timeMax: dayEnd.toISOString(),
    singleEvents: true,
    orderBy: 'startTime',
  });

  const bookedSlots = events.data.items.map(e => new Date(e.start.dateTime || e.start.date).getHours());
  
  // Count occurrences of each booked hour
  const slotCounts = {};
  for (const hour of bookedSlots) {
    slotCounts[hour] = (slotCounts[hour] || 0) + 1;
  }

  const allSlots = [9, 10, 11, 12, 13, 14, 15, 16, 17, 18];
  
  // Only exclude an hour if it has 7 or more bookings
  const available = allSlots.filter(h => (slotCounts[h] || 0) < 7);
  return available.map(h => `${h > 12 ? h - 12 : h}:00 ${h >= 12 ? 'PM' : 'AM'}`);
}

module.exports = { isSlotAvailable, bookAppointment, getAvailableSlots };
