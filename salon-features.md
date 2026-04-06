# The Barber Shop - AI Receptionist Features 💈

Your new digital receptionist, Bella, is fully integrated and ready to handle customer calls entirely autonomously. Built on advanced AI (`claude-sonnet-4-6`) and Twilio voice APIs, it delivers a deeply conversational, reliable, and frictionless booking experience for your Cambridge location.

Here is a comprehensive breakdown of everything the AI provides:

## 📞 Conversational Voice AI
- **Natural Conversations**: Uses state-of-the-art TTS (Text-to-Speech) and NLP (Natural Language Processing) to talk with customers organically, answering questions and guiding them smoothly through booking their haircuts.
- **Service & Pricing Knowledge**: Fully trained on your entire service menu—from Skin Fades ($25) and Scissor Haircuts ($30) up to your Platinum Package ($80). Bella can fluidly recommend and answer pricing inquiries on the spot.
- **Dynamic Date & Time Awareness**: Automatically calculates complex relative statements like "Next Friday morning" or "Today at 7 PM" using real-time timezone integrations to ensure flawless calendar mapping.

## 📅 Fully Automated Booking System
- **Real-Time Calendar Sync**: Bella reads directly from your owner's Google Calendar. She can instantly verify if a time slot is open and immediately create the calendar event for the customer.
- **Smart Capacity Management**: Designed for barbershops with multiple chairs. The system supports exactly **7 overlapping appointments** for any 1-hour time slot. Once 7 people book for the same hour, Bella automatically marks the slot as FULL and elegantly suggests alternative available times.
- **Location-Aware Locking**: Automatically processes all bookings exclusively for the Cambridge location (525 Hespeler Rd) to prevent customers from showing up at the wrong shop.
- **Strict Data Validation**: Validates and enforces that customers provide proper 10-digit phone numbers, directly requesting area codes if needed to ensure contact information is accurate.

## 📱 SMS Confirmations & Owner Notifications
- **Customer Confirmation Texts**: The moment a booking finishes, Twilio fires a confirmation text directly to the customer's phone containing their name, service, specific date/time, and a reminder to reply CANCEL if their plans change.
- **Owner Alerts**: You will instantly receive an SMS notification summarizing the new booking on your personal phone number the exact second a customer hangs up. 

## 🛡️ Edge Cases & Error Handling
- **Walk-in Handling**: Programmed to welcome walk-ins effortlessly, but strategically offers to lock in a guaranteed time slot for the customer.
- **De-escalation**: If a customer sounds frustrated or asks very complex questions outside of her knowledge base, Bella will apologize warmly and immediately offer to have the shop owner call them back directly.
- **Self-Healing Fallbacks**: If the AI mishears something, or if the customer provides incomplete details, Bella intelligently parses the conversation logic and fills in the blanks or asks clarifying questions rather than randomly hanging up.
