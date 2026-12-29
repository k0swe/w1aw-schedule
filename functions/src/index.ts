import { initializeApp } from 'firebase-admin/app';

export { calendar } from './calendar';
export { cleanseAdif, rerunCleanseAdif } from './cleanseAdif';
export { combineAdif } from './combineAdif';
export { createEvent } from './createEvent';
export { deleteUser } from './deleteUser';
export { downloadOriginalAdifZip } from './downloadOriginalAdifZip';
export { discordOAuthCallback, discordOAuthInitiate } from './discordOAuth';
export { initShifts } from './initShifts';
export { mutateReservation } from './mutateReservation';
export { newUser } from './newUser';
export { syncEmailVerification } from './syncEmailVerification';
// userStatusChanged function removed - approval is now handled per-event via /events/{eventId}/approvals/{userId}

initializeApp();
