// Shared fixtures/constants for the journeys. Override via env in CI.
export const MEDIA = {
  // QA fake passport VIDEO (SPECIMEN) for passport registration — no real/PII docs.
  passportVideo: process.env.PASSPORT_VIDEO || 'fixtures/media/passport-fake.mp4',
  passportFakeVideo: process.env.PASSPORT_FAKE_VIDEO || 'fixtures/media/passport-fake.mp4',
  // QA ID-card scan VIDEOs (front + back) for ID-card registration.
  idFrontVideo: process.env.ID_FRONT_VIDEO || 'fixtures/media/id-front.mp4',
  idBackVideo: process.env.ID_BACK_VIDEO || 'fixtures/media/id-back.mp4',
  // A face VIDEO that passes active+smile+passive liveness, framed not-too-close.
  faceVideo: process.env.FACE_VIDEO || 'fixtures/media/face-capture.mp4',
  // A separate face VIDEO used ONLY by the UID+face verify journeys (authenticate,
  // transaction, search-customer), which are stricter about the capture-quality
  // gate. The other face journeys keep using faceVideo above.
  faceVideoVerify: process.env.FACE_VIDEO_VERIFY || 'fixtures/media/face-verify.mp4',
  // A registrant's venue QR pass (downloaded from Register-for-Event). Injected
  // into the fake camera for the QR check-in journeys — no face involved.
  eventQr: process.env.EVENT_QR || 'fixtures/media/event-qr.png',
};

// An already-registered customer, used by the verify/auth/transaction journeys.
// Created by the platform-registration journey. Override with REGISTERED_UID.
export const REGISTERED_UID = process.env.REGISTERED_UID || '001-2003-00000018-2';

// QA test documents for Express Verification (dummy numbers, safe to commit).
// docType is one of: "EID (IDN)", "Unified Number (UN)", "Passport", "GCC ID".
// Verified QA credentials (all fire v1/sdk/ExpressVerification, ok:true):
//   EID (IDN):           784300000000022
//   Passport:            900000000027   nationality "Central African Republic" (CAF)
//   Unified Number (UN): -2
export const EXPRESS = {
  docType: process.env.EXPRESS_DOC_TYPE || 'EID (IDN)',
  number: process.env.EXPRESS_DOC_NUMBER || '784300000000022',
  // country only needed when docType is "Passport" (QA passport = Central African Republic)
  country: process.env.EXPRESS_COUNTRY || 'Central African Republic',
};

// All Express Verification document-type flows to exercise. Numbers are the
// VERIFIED QA credentials documented above — do NOT change them.
export const EXPRESS_DOCS = {
  'EID (IDN)': { number: '784300000000022' },
  'Passport': { number: '900000000027', country: 'Central African Republic' },
  'Unified Number (UN)': { number: '-2' },
};

// Manual Entry registration (Platform Registration → Manual Entry) requires
// Gov Verification enabled (Settings → Mode → Gov Verification). It validates
// the typed number against government records, so it uses the SAME QA numbers as
// Express Verification (per tester). Document Type select: "EID (IDN)" / "Passport"
// / "GCC ID" — we drive EID and Passport (GCC ID ignored).
export const MANUAL_DOCS = {
  'EID (IDN)': { number: process.env.MANUAL_EID || '784300000000022' },
  'Passport': {
    number: process.env.MANUAL_PASSPORT || '900000000027',
    country: process.env.MANUAL_PASSPORT_COUNTRY || 'Central African Republic',
  },
};

// Authentication document options (dropdown: UID / Passport / ID Card).
// Authenticate cross-checks the document against the face, so each number must
// be one actually registered to this face identity — i.e. the numbers on the QA
// testing documents we register (NOT the Express QA numbers, which belong to
// separate Express-only profiles and are rejected here). Verified ok:true:
//   UID:      001-2003-00000018-2 (the registered customer)
//   Passport: N00000030  (QA passport video, surname Aryan / Abhiraj, nationality IND)
//   ID Card:  784200345009003  (QA ID card 784-2003-4500900-3)
export const AUTH_DOCS = {
  'UID': { number: REGISTERED_UID },
  'Passport': {
    number: process.env.AUTH_PASSPORT || 'N00000030',
    country: process.env.AUTH_PASSPORT_COUNTRY || 'India',
  },
  'ID Card': { number: process.env.AUTH_ID_CARD || '784200345009003' },
};
