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
  fetchAvailableDoctors,
  fetchPatientConsents,
  fetchRankedHospitals,
  fetchRegionMeta,
  reserveHospitalBed,
  resolveWardByCoordinates,
  revokePatientConsent,
  searchLocalities,
} from './adapters/careApi';

export * from './adapters/types';
export * from './patient';
