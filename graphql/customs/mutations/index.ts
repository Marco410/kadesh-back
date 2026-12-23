import authenticateUserWithGoogle from "./auth/authenticateUserWithGoogle";
import registerUser from "./auth/registerUser";
import passwordReset from "./auth/passwordReset";
import importBusinessLeadFromGoogle from "./importBusinessLeadFromGoogle";
import importPetPlace from "./importPetPlace";
import syncLeadsFront from "./syncLeadsFront";
import syncBusinessLeadsFromGoogle from "./syncBusinessLeadsFromGoogle";
import createCompanySubscription from "./createCompanySubscription";
import addOwnLead from "./addOwnLead";
import remainingCredits from "./subcription/remainingCredits";
import purchaseCredits from "./credits/purchaseCredits";
import grantAdminCredits from "./credits/grantAdminCredits";
import updatePlanFeatureCatalog from "./saas/updatePlanFeatureCatalog";
import companyBilling from "./saas/companyBilling";
import sendTestEmail from "./sendTestEmail";
import sendAdminBroadcastEmail from "./sendAdminBroadcastEmail";
import updateCompanyAiSettings from "./ai/updateCompanyAiSettings";
import generateMarketInsight from "./ai/generateMarketInsight";
import dailyDigest from "../ai/dailyDigest";
import companyBrief from "../ai/companyBrief";
import syncEstablishmentsFromInegi from "./inegi/syncEstablishmentsFromInegi";
import syncLeadsFromInegi from "./inegi/syncLeadsFromInegi";
import promoteInegiEstablishmentToLead from "./inegi/promoteInegiEstablishmentToLead";
import fetchInegiIndicator from "./inegi/fetchInegiIndicator";
import veterinaryMutations from "./pet/veterinary";
import createAnimalReport from "./pet/createAnimalReport";
import animalClaims from "./pet/animalClaims";
import closeAnimalReport from "./pet/closeAnimalReport";
import animalSightings from "./pet/animalSightings";
import petPaws from "./pet/paws";
import storeMutations from "./store";
import posMutations from "./pos";
import startDonation from "./donations/startDonation";
import settleDonation from "./donations/settleDonation";
import sendAnimalFollowUps from "./pet/sendAnimalFollowUps";
import adoptionApplications from "./pet/adoptionApplications";
import petCardMutations from "./pet/card";
import petEventMutations from "./pet/events";
import adMutations from "./pet/ads";
import rescueMutations from "./pet/rescue";
import unsubscribeBlog from "./unsubscribeBlog";
import publishScheduledPosts from "./publishScheduledPosts";
import upsertDraftSystemRelease from "./upsertDraftSystemRelease";
import updateCompanyWhatsappSettings from "./whatsapp/updateCompanyWhatsappSettings";
import testCompanyWhatsappConnection from "./whatsapp/testCompanyWhatsappConnection";
import sendWhatsAppMessage from "./whatsapp/sendWhatsAppMessage";
import importWhatsAppChatExport from "./whatsapp/importWhatsAppChatExport";
import startWhatsAppConversation from "./whatsapp/startWhatsAppConversation";
import sendWhatsAppMediaMessage from "./whatsapp/sendWhatsAppMediaMessage";
import assignWhatsAppConversation from "./whatsapp/assignWhatsAppConversation";
import deleteWhatsAppConversation from "./whatsapp/deleteWhatsAppConversation";
import linkWhatsAppContactToLead from "./whatsapp/linkWhatsAppContactToLead";
import discoverWhatsappAccount from "./whatsapp/discoverWhatsappAccount";
import getGoogleCalendarAuthUrl from "./googleCalendar/getGoogleCalendarAuthUrl";
import connectGoogleCalendarAccount from "./googleCalendar/connectGoogleCalendarAccount";
import disconnectGoogleCalendarAccount from "./googleCalendar/disconnectGoogleCalendarAccount";
import refreshGoogleCalendarList from "./googleCalendar/refreshGoogleCalendarList";
import toggleGoogleCalendarSelection from "./googleCalendar/toggleGoogleCalendarSelection";
import setGoogleCalendarPushSettings from "./googleCalendar/setGoogleCalendarPushSettings";
import trackEvents from "./activity/trackEvents";
import adminCompanyOps from "./admin/companyOps";
import adminPosServices from "./admin/posServices";
import adminPosPortalAccess from "./admin/posPortalAccess";
import adminPosDepositAccounts from "./admin/posDepositAccounts";
import adminAccountControl from "./admin/accountControl";
import adminAnimals from "./admin/animals";
import adminPaws from "./admin/paws";
import adminStoreOrders from "./admin/storeOrders";
import adminZoneAlerts from "./admin/zoneAlerts";
import adminErrorIssues from "./admin/errorIssues";
import adminSecurity from "./admin/security";
import rollupDailyUsage from "./rollupDailyUsage";
import markAllNotificationsRead from "./notifications/markAllNotificationsRead";
import pushTokens from "./notifications/pushTokens";
import deleteMyAccount from "./account/deleteMyAccount";
import moderation from "./moderation/moderation";
import requestServiceDiagnosis from "./services/requestServiceDiagnosis";

const customMutation = {
  typeDefs: `
    ${authenticateUserWithGoogle.typeDefs}
    ${registerUser.typeDefs}
    ${passwordReset.typeDefs}
    ${importPetPlace.typeDefs}
    ${importBusinessLeadFromGoogle.typeDefs}
    ${syncBusinessLeadsFromGoogle.typeDefs}
    ${syncLeadsFront.typeDefs}
    ${createCompanySubscription.typeDefs}
    ${addOwnLead.typeDefs}
    ${remainingCredits.typeDefs}
    ${purchaseCredits.typeDefs}
    ${grantAdminCredits.typeDefs}
    ${updatePlanFeatureCatalog.typeDefs}
    ${companyBilling.typeDefs}
    ${sendTestEmail.typeDefs}
    ${sendAdminBroadcastEmail.typeDefs}
    ${updateCompanyAiSettings.typeDefs}
    ${dailyDigest.typeDefs}
    ${companyBrief.typeDefs}
    ${generateMarketInsight.typeDefs}
    ${syncEstablishmentsFromInegi.typeDefs}
    ${syncLeadsFromInegi.typeDefs}
    ${promoteInegiEstablishmentToLead.typeDefs}
    ${fetchInegiIndicator.typeDefs}
    ${veterinaryMutations.typeDefs}
    ${createAnimalReport.typeDefs}
    ${animalClaims.typeDefs}
    ${closeAnimalReport.typeDefs}
    ${animalSightings.typeDefs}
    ${petPaws.typeDefs}
    ${storeMutations.typeDefs}
    ${posMutations.typeDefs}
    ${startDonation.typeDefs}
    ${settleDonation.typeDefs}
    ${sendAnimalFollowUps.typeDefs}
    ${adoptionApplications.typeDefs}
    ${petCardMutations.typeDefs}
    ${petEventMutations.typeDefs}
    ${adMutations.typeDefs}
    ${rescueMutations.typeDefs}
    ${unsubscribeBlog.typeDefs}
    ${publishScheduledPosts.typeDefs}
    ${upsertDraftSystemRelease.typeDefs}
    ${updateCompanyWhatsappSettings.typeDefs}
    ${testCompanyWhatsappConnection.typeDefs}
    ${sendWhatsAppMessage.typeDefs}
    ${importWhatsAppChatExport.typeDefs}
    ${startWhatsAppConversation.typeDefs}
    ${sendWhatsAppMediaMessage.typeDefs}
    ${assignWhatsAppConversation.typeDefs}
    ${deleteWhatsAppConversation.typeDefs}
    ${linkWhatsAppContactToLead.typeDefs}
    ${discoverWhatsappAccount.typeDefs}
    ${getGoogleCalendarAuthUrl.typeDefs}
    ${connectGoogleCalendarAccount.typeDefs}
    ${disconnectGoogleCalendarAccount.typeDefs}
    ${refreshGoogleCalendarList.typeDefs}
    ${toggleGoogleCalendarSelection.typeDefs}
    ${setGoogleCalendarPushSettings.typeDefs}
    ${trackEvents.typeDefs}
    ${adminCompanyOps.typeDefs}
    ${adminPosServices.typeDefs}
    ${adminPosDepositAccounts.typeDefs}
    ${adminPosPortalAccess.typeDefs}
    ${adminAccountControl.typeDefs}
    ${adminAnimals.typeDefs}
    ${adminPaws.typeDefs}
    ${adminStoreOrders.typeDefs}
    ${adminZoneAlerts.typeDefs}
    ${adminErrorIssues.typeDefs}
    ${adminSecurity.typeDefs}
    ${rollupDailyUsage.typeDefs}
    ${markAllNotificationsRead.typeDefs}
    ${pushTokens.typeDefs}
    ${deleteMyAccount.typeDefs}
    ${moderation.typeDefs}
    ${requestServiceDiagnosis.typeDefs}
  `,
  definitions: `
    ${authenticateUserWithGoogle.definition}
    ${registerUser.definition}
    ${passwordReset.definition}
    ${importPetPlace.definition}
    ${importBusinessLeadFromGoogle.definition}
    ${syncBusinessLeadsFromGoogle.definition}
    ${syncLeadsFront.definition}
    ${createCompanySubscription.definition}
    ${addOwnLead.definition}
    ${remainingCredits.definition}
    ${purchaseCredits.definition}
    ${grantAdminCredits.definition}
    ${updatePlanFeatureCatalog.definition}
    ${companyBilling.definition}
    ${sendTestEmail.definition}
    ${sendAdminBroadcastEmail.definition}
    ${updateCompanyAiSettings.definition}
    ${dailyDigest.mutationDefinition}
    ${companyBrief.mutationDefinition}
    ${generateMarketInsight.mutationDefinition}
    ${syncEstablishmentsFromInegi.definition}
    ${syncLeadsFromInegi.definition}
    ${promoteInegiEstablishmentToLead.definition}
    ${fetchInegiIndicator.definition}
    ${veterinaryMutations.definition}
    ${createAnimalReport.definition}
    ${animalClaims.definition}
    ${closeAnimalReport.definition}
    ${animalSightings.definition}
    ${petPaws.definition}
    ${storeMutations.definition}
    ${posMutations.definition}
    ${startDonation.definition}
    ${settleDonation.definition}
    ${sendAnimalFollowUps.definition}
    ${adoptionApplications.definition}
    ${petCardMutations.definition}
    ${petEventMutations.definition}
    ${adMutations.definition}
    ${rescueMutations.definition}
    ${unsubscribeBlog.definition}
    ${publishScheduledPosts.definition}
    ${upsertDraftSystemRelease.definition}
    ${updateCompanyWhatsappSettings.definition}
    ${testCompanyWhatsappConnection.definition}
    ${sendWhatsAppMessage.definition}
    ${importWhatsAppChatExport.definition}
    ${startWhatsAppConversation.definition}
    ${sendWhatsAppMediaMessage.definition}
    ${assignWhatsAppConversation.definition}
    ${deleteWhatsAppConversation.definition}
    ${linkWhatsAppContactToLead.definition}
    ${discoverWhatsappAccount.definition}
    ${getGoogleCalendarAuthUrl.definition}
    ${connectGoogleCalendarAccount.definition}
    ${disconnectGoogleCalendarAccount.definition}
    ${refreshGoogleCalendarList.definition}
    ${toggleGoogleCalendarSelection.definition}
    ${setGoogleCalendarPushSettings.definition}
    ${trackEvents.definition}
    ${adminCompanyOps.definition}
    ${adminPosServices.definition}
    ${adminPosDepositAccounts.definition}
    ${adminPosPortalAccess.definition}
    ${adminAccountControl.definition}
    ${adminAnimals.definition}
    ${adminPaws.definition}
    ${adminStoreOrders.definition}
    ${adminZoneAlerts.definition}
    ${adminErrorIssues.definition}
    ${adminSecurity.definition}
    ${rollupDailyUsage.definition}
    ${markAllNotificationsRead.definition}
    ${pushTokens.definition}
    ${deleteMyAccount.definition}
    ${moderation.definition}
    ${requestServiceDiagnosis.definition}
  `,
  resolvers: {
    ...authenticateUserWithGoogle.resolver,
    ...registerUser.resolver,
    ...passwordReset.resolver,
    ...importPetPlace.resolver,
    ...importBusinessLeadFromGoogle.resolver,
    ...syncBusinessLeadsFromGoogle.resolver,
    ...syncLeadsFront.resolver,
    ...createCompanySubscription.resolver,
    ...addOwnLead.resolver,
    ...remainingCredits.resolver,
    ...purchaseCredits.resolver,
    ...grantAdminCredits.resolver,
    ...updatePlanFeatureCatalog.resolver,
    ...companyBilling.resolver,
    ...sendTestEmail.resolver,
    ...sendAdminBroadcastEmail.resolver,
    ...updateCompanyAiSettings.resolver,
    ...dailyDigest.mutationResolver,
    ...companyBrief.mutationResolver,
    ...generateMarketInsight.mutationResolver,
    ...syncEstablishmentsFromInegi.resolver,
    ...syncLeadsFromInegi.resolver,
    ...promoteInegiEstablishmentToLead.resolver,
    ...fetchInegiIndicator.resolver,
    ...veterinaryMutations.resolver,
    ...createAnimalReport.resolver,
    ...animalClaims.resolver,
    ...closeAnimalReport.resolver,
    ...animalSightings.resolver,
    ...petPaws.resolver,
    ...storeMutations.resolver,
    ...posMutations.resolver,
    ...startDonation.resolver,
    ...settleDonation.resolver,
    ...sendAnimalFollowUps.resolver,
    ...adoptionApplications.resolver,
    ...petCardMutations.resolver,
    ...petEventMutations.resolver,
    ...adMutations.resolver,
    ...rescueMutations.resolver,
    ...unsubscribeBlog.resolver,
    ...publishScheduledPosts.resolver,
    ...upsertDraftSystemRelease.resolver,
    ...updateCompanyWhatsappSettings.resolver,
    ...testCompanyWhatsappConnection.resolver,
    ...sendWhatsAppMessage.resolver,
    ...importWhatsAppChatExport.resolver,
    ...startWhatsAppConversation.resolver,
    ...sendWhatsAppMediaMessage.resolver,
    ...assignWhatsAppConversation.resolver,
    ...deleteWhatsAppConversation.resolver,
    ...linkWhatsAppContactToLead.resolver,
    ...discoverWhatsappAccount.resolver,
    ...getGoogleCalendarAuthUrl.resolver,
    ...connectGoogleCalendarAccount.resolver,
    ...disconnectGoogleCalendarAccount.resolver,
    ...refreshGoogleCalendarList.resolver,
    ...toggleGoogleCalendarSelection.resolver,
    ...setGoogleCalendarPushSettings.resolver,
    ...trackEvents.resolver,
    ...adminCompanyOps.resolver,
    ...adminPosServices.resolver,
    ...adminPosDepositAccounts.resolver,
    ...adminPosPortalAccess.resolver,
    ...adminAccountControl.resolver,
    ...adminAnimals.resolver,
    ...adminPaws.resolver,
    ...adminStoreOrders.resolver,
    ...adminZoneAlerts.resolver,
    ...adminErrorIssues.resolver,
    ...adminSecurity.resolver,
    ...rollupDailyUsage.resolver,
    ...markAllNotificationsRead.resolver,
    ...pushTokens.resolver,
    ...deleteMyAccount.resolver,
    ...moderation.resolver,
    ...requestServiceDiagnosis.resolver,
  },
  extraResolvers: {
    AuthenticateUserWithGoogleResult: {
      __resolveType: (obj: { __typename?: string }) => obj.__typename ?? null,
    },
  },
};

export default customMutation;
