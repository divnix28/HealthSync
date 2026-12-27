export {
  ApiError,
  apiRequest,
  configureCareApiClient,
} from './adapters/apiClient';
export type {
  CareApiClientConfig,
  RequestOptions,
} from './adapters/apiClient';

export {
  configureCareAuthAdapter,
  getCareAccessToken,
  getCarePatientId,
  getCareSession,
  notifyCareUnauthorized,
} from './adapters/authAdapter';
export type {
  CareAuthAdapter,
  CareAuthSession,
} from './adapters/authAdapter';

export {
  assessTriage,
  bookConsultation,
  completeConsultation,
  fetchAvailableDoctors,
  fetchDoctorQueue,
  fetchPatientConsents,
  fetchRankedHospitals,
  fetchRegionMeta,
  reserveHospitalBed,
  resolveWardByCoordinates,
  revokePatientConsent,
  searchLocalities,
  submitPharmacyDailyLog,
} from './adapters/careApi';

export * from './adapters/types';
export * from './patient';
export * from './consult';
export * from './doctor';
export * from './pharmacy';
