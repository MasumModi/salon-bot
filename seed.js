/**
 * seed.js — Populates salon.db with realistic dummy data for demo/testing.
 * Run: node seed.js
 */
const { saveBooking, getAllBookings, updateBooking } = require('./db');

const BARBERS = ['Marcus', 'Jay', 'Dev', 'Kosta', 'Riz', 'Tolu'];

const SERVICES = [
  { name: "Skin Fade",       price: 25  },
  { name: "Men's Haircut",   price: 20  },
  { name: "Beard Trim",      price: 15  },
  { name: "Platinum Package",price: 80  },
  { name: "Scissor Cut",     price: 30  },
  { name: "Beard w/Scissor", price: 20  },
  { name: "Hot Towel Shave", price: 20  },
  { name: "Kids Cut",        price: 20  },
  { name: "Men's Facial",    price: 60  },
  { name: "Hair Color",      price: 35  },
  { name: "Highlights",      price: 60  },
];

const CUSTOMERS = [
  { name: "Aiden Clarke",    phone: "+14162345001" },
  { name: "Marcus Brown",    phone: "+14162345002" },
  { name: "Ryan Patel",      phone: "+14162345003" },
  { name: "Jordan Smith",    phone: "+14162345004" },
  { name: "Liam O'Brien",    phone: "+14162345005" },
  { name: "Ethan Kim",       phone: "+14162345006" },
  { name: "Noah Williams",   phone: "+14162345007" },
  { name: "Tyler Hassan",    phone: "+14162345008" },
  { name: "Omar Al-Farsi",   phone: "+14162345009" },
  { name: "Dante Robinson",  phone: "+14162345010" },
  { name: "Chris Nguyen",    phone: "+14162345011" },
  { name: "Sam Kowalski",    phone: "+14162345012" },
  { name: "Leo Marques",     phone: "+14162345013" },
  { name: "James Thornton",  phone: "+14162345014" },
  { name: "Kai Nakamura",    phone: "+14162345015" },
];

// Helper: random pick from array
const pick = arr => arr[Math.floor(Math.random() * arr.length)];

// Generate dates spread across the last 3 weeks and next 1 week
function randomDateTime(offsetDaysMin, offsetDaysMax) {
  const now = Date.now();
  const dayMs = 86400000;
  const offset = (offsetDaysMin + Math.random() * (offsetDaysMax - offsetDaysMin)) * dayMs;
  const base = new Date(now + offset);
  // Set a business hour (9am – 7pm)
  const hour = 9 + Math.floor(Math.random() * 11);
  const minute = [0, 30][Math.floor(Math.random() * 2)];
  base.setHours(hour, minute, 0, 0);
  return base.toISOString();
}

const bookings = [
  // --- Past bookings (last 3 weeks) ---
  { customer: CUSTOMERS[0],  service: SERVICES[0],  barber: "Marcus",  status: "Paid",   daysOffset: -20 },
  { customer: CUSTOMERS[1],  service: SERVICES[3],  barber: "Jay",     status: "Paid",   daysOffset: -18 },
  { customer: CUSTOMERS[2],  service: SERVICES[1],  barber: "Dev",     status: "Paid",   daysOffset: -17 },
  { customer: CUSTOMERS[3],  service: SERVICES[4],  barber: "Kosta",   status: "Paid",   daysOffset: -15 },
  { customer: CUSTOMERS[4],  service: SERVICES[2],  barber: "Riz",     status: "Paid",   daysOffset: -14 },
  { customer: CUSTOMERS[5],  service: SERVICES[8],  barber: "Marcus",  status: "Paid",   daysOffset: -13 },
  { customer: CUSTOMERS[6],  service: SERVICES[0],  barber: "Tolu",    status: "Paid",   daysOffset: -12 },
  { customer: CUSTOMERS[7],  service: SERVICES[5],  barber: "Jay",     status: "Paid",   daysOffset: -11 },
  { customer: CUSTOMERS[8],  service: SERVICES[3],  barber: "Dev",     status: "Paid",   daysOffset: -10 },
  { customer: CUSTOMERS[9],  service: SERVICES[6],  barber: "Tolu",    status: "Paid",   daysOffset:  -9 },
  { customer: CUSTOMERS[10], service: SERVICES[1],  barber: "Riz",     status: "Paid",   daysOffset:  -8 },
  { customer: CUSTOMERS[11], service: SERVICES[9],  barber: "Kosta",   status: "Paid",   daysOffset:  -7 },
  { customer: CUSTOMERS[12], service: SERVICES[10], barber: "Marcus",  status: "Paid",   daysOffset:  -6 },
  { customer: CUSTOMERS[0],  service: SERVICES[2],  barber: "Jay",     status: "Paid",   daysOffset:  -5 },
  { customer: CUSTOMERS[13], service: SERVICES[0],  barber: "Dev",     status: "Paid",   daysOffset:  -4 },
  // Recent — some unpaid
  { customer: CUSTOMERS[3],  service: SERVICES[3],  barber: "Kosta",   status: "Unpaid", daysOffset:  -3 },
  { customer: CUSTOMERS[14], service: SERVICES[1],  barber: "Tolu",    status: "Paid",   daysOffset:  -3 },
  { customer: CUSTOMERS[5],  service: SERVICES[7],  barber: "Riz",     status: "Unpaid", daysOffset:  -2 },
  { customer: CUSTOMERS[8],  service: SERVICES[4],  barber: "Marcus",  status: "Paid",   daysOffset:  -2 },
  { customer: CUSTOMERS[2],  service: SERVICES[6],  barber: "Jay",     status: "Unpaid", daysOffset:  -1 },
  // Today
  { customer: CUSTOMERS[6],  service: SERVICES[0],  barber: "Dev",     status: "Paid",   daysOffset:   0 },
  { customer: CUSTOMERS[11], service: SERVICES[8],  barber: "Kosta",   status: "Unpaid", daysOffset:   0 },
  { customer: CUSTOMERS[1],  service: SERVICES[3],  barber: "Unassigned", status: "Unpaid", daysOffset: 0 },
  // Upcoming
  { customer: CUSTOMERS[4],  service: SERVICES[2],  barber: "Unassigned", status: "Unpaid", daysOffset: 1 },
  { customer: CUSTOMERS[9],  service: SERVICES[0],  barber: "Unassigned", status: "Unpaid", daysOffset: 2 },
  { customer: CUSTOMERS[12], service: SERVICES[5],  barber: "Unassigned", status: "Unpaid", daysOffset: 3 },
  { customer: CUSTOMERS[7],  service: SERVICES[1],  barber: "Unassigned", status: "Unpaid", daysOffset: 5 },
];

console.log('Seeding dummy data...\n');

for (const entry of bookings) {
  const dateTime = randomDateTime(entry.daysOffset - 0.3, entry.daysOffset + 0.3);
  const bookingData = {
    name:     entry.customer.name,
    phone:    entry.customer.phone,
    service:  entry.service.name,
    dateTime,
    stylist:  entry.barber,
  };

  saveBooking(bookingData);

  // Get the booking we just inserted and update status
  const all = getAllBookings();
  const latest = all.find(b =>
    b.customer_phone === entry.customer.phone &&
    b.date_time === dateTime
  );
  if (latest) {
    updateBooking(latest.id, {
      paymentStatus: entry.status,
      amount: entry.service.price,
      barber: entry.barber,
    });
  }
}

const all = getAllBookings();
console.log(`\nSeeded ${all.length} bookings across ${new Set(all.map(b => b.customer_name)).size} customers.`);

// Summary
const paid   = all.filter(b => b.payment_status === 'Paid');
const unpaid = all.filter(b => b.payment_status === 'Unpaid');
const rev    = paid.reduce((s, b) => s + (b.amount || 0), 0);
console.log(`Paid: ${paid.length} | Unpaid: ${unpaid.length} | Revenue: $${rev.toFixed(2)}`);
console.log('\nDone! Start your server with: npm start\n');
