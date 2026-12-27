export {
  ApiError,
  apiRequest,
  configureCareApiClient,
} from './adapters/apiClient';

export {
  configureCareAuthAdapter,
  getCareAccessToken,
  getCareFacilityId,
  getCarePatientId,
  getCareSession,
  getCareWardId,
  notifyCareUnauthorized,
} from './adapters/authAdapter';

export {
  CANONICAL_LAB_METRICS,
  CANONICAL_OTC_METRICS,
  CANONICAL_SURVEILLANCE_KEYS,
  TARGET_DISEASES,
  TRANSFER_SUPPLY_TYPES,
} from './adapters/constants';

export {
  acceptTransfer,
  assessTriage,
  bookConsultation,
  completeConsultation,
  createTransferRequest,
  fetchAvailableDoctors,
  fetchDoctorQueue,
  fetchPatientConsents,
  fetchRankedHospitals,
  fetchRegionMeta,
  fetchResourceForecast,
  fetchTransferMatches,
  reserveHospitalBed,
  resolveWardByCoordinates,
  revokePatientConsent,
  searchLocalities,
  submitPharmacyDailyLog,
} from './adapters/careApi';

export * from './patient';
export * from './consult';
export * from './doctor';
export * from './pharmacy';
