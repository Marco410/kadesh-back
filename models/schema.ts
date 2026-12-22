import Animal from "./Pet/Animal/Animal";
import AnimalType from "./Pet/Animal/AnimalType/AnimalType";
import AnimalMultimedia from "./Pet/Animal/AnimalMultimedia/AnimalMultimedia";
import AnimalFavorite from "./Pet/Animal/AnimalFavorite/AnimalFavorite";
import AnimalLog from "./Pet/Animal/AnimalLog/AnimalLog";
import AnimalView from "./Pet/Animal/AnimalView/AnimalView";
import AnimalComment from "./Pet/Animal/AnimalComment/AnimalComment";
import AnimalClaim from "./Pet/Animal/AnimalClaim/AnimalClaim";
import AnimalSighting from "./Pet/Animal/AnimalSighting/AnimalSighting";
import AdoptionApplication from "./Pet/Animal/AdoptionApplication/AdoptionApplication";
import User from "./User/User";
import UserAuthLog from "./User/UserAuthLog/UserAuthLog";
import UserActivityDay from "./User/UserActivityDay/UserActivityDay";
import ActivityEvent from "./ActivityEvent/ActivityEvent";
import ErrorIssue from "./ErrorIssue/ErrorIssue";
import BlockedIp from "./Security/BlockedIp/BlockedIp";
import { withActivityHooks } from "../utils/activity/listActivityHooks";
import AnimalBreed from "./Pet/Animal/AnimalBreed/AnimalBreed";
import Pet from "./Pet/Pet";
import PetMultimedia from "./Pet/PetMultimedia/PetMultimedia";
import PetOwner from "./Pet/PetOwner/PetOwner";
import PetHealthRecord from "./Pet/HealthRecord/PetHealthRecord";
import PetHealthRecordAttachment from "./Pet/HealthRecord/PetHealthRecordAttachment/PetHealthRecordAttachment";
import PetReminder from "./Pet/Reminder/PetReminder";
import PetPlace from "./Pet/PetPlace/PetPlace";
import RescueOrganization from "./Pet/RescueOrganization/RescueOrganization";
import RescueOrganizationMember from "./Pet/RescueOrganization/RescueOrganizationMember/RescueOrganizationMember";
import PetTransfer from "./Pet/PetTransfer/PetTransfer";
import PawAccount from "./Pet/Paws/PawAccount";
import PawTransaction from "./Pet/Paws/PawTransaction";
import PetPlaceAppointment from "./Pet/PetPlace/PetPlaceAppointment/PetPlaceAppointment";
import PetPlaceLike from "./Pet/PetPlace/PetPlaceLike/PetPlaceLike";
import PetPlaceService from "./Pet/PetPlace/PetPlaceService/PetPlaceService";
import PetPlaceSearchArea from "./Pet/PetPlace/PetPlaceSearchArea/PetPlaceSearchArea";
import PetEvent from "./Pet/PetEvent/PetEvent";
import PetEventSession from "./Pet/PetEvent/PetEventSession/PetEventSession";
import PetEventMultimedia from "./Pet/PetEvent/PetEventMultimedia/PetEventMultimedia";
import PetEventInterest from "./Pet/PetEvent/PetEventInterest/PetEventInterest";
import Schedule from "./Pet/Schedule/Schedule";
import SocialMedia from "./Pet/SocialMedia/SocialMedia";
import SystemRelease from "./SystemRelease/SystemRelease";
import Review from "./Pet/Review/Review";
import Product from "./Pet/Store/Product/Product";
import WishList from "./Pet/Store/WishList/WishList";
import Cart from "./Pet/Store/Cart/Cart";
import Order from "./Pet/Store/Order/Order";
import Payment from "./Pet/Store/Payment/Payment";
import PaymentMethod from "./Pet/Store/PaymentMethod/PaymentMethod";
import StoreCategory from "./Pet/Store/StoreCategory/StoreCategory";
import StoreCoupon from "./Pet/Store/StoreCoupon/StoreCoupon";
import StoreCouponRedemption from "./Pet/Store/StoreCouponRedemption/StoreCouponRedemption";
import StoreBrand from "./Pet/Store/StoreBrand/StoreBrand";
import StoreProduct from "./Pet/Store/StoreProduct/StoreProduct";
import StoreProductVariant from "./Pet/Store/StoreProductVariant/StoreProductVariant";
import StoreProductImage from "./Pet/Store/StoreProductImage/StoreProductImage";
import StoreProductReview from "./Pet/Store/StoreProductReview/StoreProductReview";
import StoreWishlistItem from "./Pet/Store/StoreWishlistItem/StoreWishlistItem";
import StoreAddress from "./Pet/Store/StoreAddress/StoreAddress";
import StoreOrder from "./Pet/Store/StoreOrder/StoreOrder";
import StoreOrderItem from "./Pet/Store/StoreOrderItem/StoreOrderItem";
import StoreOrderEvent from "./Pet/Store/StoreOrderEvent/StoreOrderEvent";
import StorePayment from "./Pet/Store/StorePayment/StorePayment";
import Donation from "./Pet/Donation/Donation";
import StoreShipment from "./Pet/Store/StoreShipment/StoreShipment";
import StoreSettings from "./Pet/Store/StoreSettings/StoreSettings";
import StoreSubscription from "./Pet/Store/StoreSubscription/StoreSubscription";
import StoreSubscriptionItem from "./Pet/Store/StoreSubscriptionItem/StoreSubscriptionItem";
import TokenNotification from "./TokenNotification/TokenNotification";
import Notification from "./Notification/Notification";
import ContentReport from "./Moderation/ContentReport/ContentReport";
import UserBlock from "./Moderation/UserBlock/UserBlock";
import Ad from "./Pet/Ad/Ad";
import AdDailyStat from "./Pet/Ad/AdDailyStat/AdDailyStat";
import Post from "./Blog/Post/Post";
import PostComment from "./Blog/Post/PostComment/PostComment";
import PostLike from "./Blog/Post/PostLike/PostLike";
import PostFavorite from "./Blog/Post/PostFavorite/PostFavorite";
import PostView from "./Blog/Post/PostView/PostView";
import Tag from "./Blog/Tag/Tag";
import Category from "./Blog/Category/Category";
import BlogSubscription from "./Blog/BlogSubscription/BlogSubscription";
import Role from "./Role/Role";
import PetPlaceType from "./Pet/PetPlace/PetPlaceType/PetPlaceType";
import ContactForm from "./ContactForm/ContactForm";
import MetaDataDeletionRequest from "./Saas/MetaDataDeletionRequest/MetaDataDeletionRequest";
import TechBusinessLead from "./Saas/Tech/BusinessLead/TechBusinessLead";
import TechStatusBusinessLead from "./Saas/Tech/StatusBusinessLead/TechStatusBusinessLead";
import TechLeadStageChange from "./Saas/Tech/LeadStageChange/TechLeadStageChange";
import TechFollowUpTask from "./Saas/Tech/FollowUpTask/TechFollowUpTask";
import TechProposal from "./Saas/Tech/Proposal/TechProposal";
import TechSalesActivity from "./Saas/Tech/SalesActivity/TechSalesActivity";
import TechTask from "./Saas/Tech/Task/TechTask";
import TechFile from "./Saas/Tech/TechFiles/TechFiles";
import TechLeadSyncLog from "./Saas/Tech/LeadSyncLog/TechLeadSyncLog";
import TechAiCallLog from "./Saas/Tech/AiCallLog/TechAiCallLog";
import TechAiInsight from "./Saas/Tech/AiInsight/TechAiInsight";
import TechInegiEconomicActivity from "./Saas/Tech/Inegi/EconomicActivity/TechInegiEconomicActivity";
import TechInegiEstablishment from "./Saas/Tech/Inegi/Establishment/TechInegiEstablishment";
import TechInegiGeoBoundary from "./Saas/Tech/Inegi/GeoBoundary/TechInegiGeoBoundary";
import TechInegiIndicator from "./Saas/Tech/Inegi/Indicator/TechInegiIndicator";
import TechInegiSyncLog from "./Saas/Tech/Inegi/SyncLog/TechInegiSyncLog";
import SaasCompany from "./Saas/SaasCompany/SaasCompany";
import SaasPlan from "./Saas/SaasPlan/SaasPlan";
import SaasCredit from "./Saas/SaasCredit/SaasCredit";
import SaasCompanyMonthlyLeadSync from "./Saas/SaasCompanyMonthlyLeadSync/SaasCompanyMonthlyLeadSync";
import SaasCompanyCreditPeriod from "./Saas/SaasCompanyCreditPeriod/SaasCompanyCreditPeriod";
import SaasCompanyCreditLedger from "./Saas/SaasCompanyCreditLedger/SaasCompanyCreditLedger";
import SaasCompanyNote from "./Saas/SaasCompanyNote/SaasCompanyNote";
import SaasCompanyDailyUsage from "./Saas/SaasCompanyDailyUsage/SaasCompanyDailyUsage";
import SaasCompanySubscription from "./Saas/SaasCompanySubscription/SaasCompanySubscription";
import SaasCompanyApp from "./Saas/SaasCompanyApp/SaasCompanyApp";
import PosBranch from "./Pos/PosBranch/PosBranch";
import PosRegister from "./Pos/PosRegister/PosRegister";
import PosRole from "./Pos/PosRole/PosRole";
import PosStaff from "./Pos/PosStaff/PosStaff";
import PosCategory from "./Pos/PosCategory/PosCategory";
import PosBrand from "./Pos/PosBrand/PosBrand";
import PosProduct from "./Pos/PosProduct/PosProduct";
import PosVariant from "./Pos/PosVariant/PosVariant";
import PosBarcode from "./Pos/PosBarcode/PosBarcode";
import PosStock from "./Pos/PosStock/PosStock";
import PosStockMovement from "./Pos/PosStockMovement/PosStockMovement";
import PosShift from "./Pos/PosShift/PosShift";
import PosCashMovement from "./Pos/PosCashMovement/PosCashMovement";
import PosSale from "./Pos/PosSale/PosSale";
import PosSaleItem from "./Pos/PosSaleItem/PosSaleItem";
import PosPayment from "./Pos/PosPayment/PosPayment";
import PosCustomer from "./Pos/PosCustomer/PosCustomer";
import PosCustomerMovement from "./Pos/PosCustomerMovement/PosCustomerMovement";
import PosLoyaltyProgram from "./Pos/PosLoyaltyProgram/PosLoyaltyProgram";
import PosLoyaltyCard from "./Pos/PosLoyaltyCard/PosLoyaltyCard";
import PosLoyaltyEvent from "./Pos/PosLoyaltyEvent/PosLoyaltyEvent";
import PosAiScan from "./Pos/PosAiScan/PosAiScan";
import PosBusinessSettings from "./Pos/PosBusinessSettings/PosBusinessSettings";
import PosActivity from "./Pos/PosActivity/PosActivity";
import PosDevice from "./Pos/PosDevice/PosDevice";
import PosServiceAccount from "./Pos/PosServiceAccount/PosServiceAccount";
import PosServicePayment from "./Pos/PosServicePayment/PosServicePayment";
import PosCardProviderAccount from "./Pos/PosCardProviderAccount/PosCardProviderAccount";
import PosCardCharge from "./Pos/PosCardCharge/PosCardCharge";
import PosSaleReturn from "./Pos/PosSaleReturn/PosSaleReturn";
import SaasPaymentMethod from "./Saas/SaasPaymentMethod/SaasPaymentMethod";
import SaasPayment from "./Saas/SaasPayment/SaasPayment";
import SaasProject from "./Saas/Project/SaasProject";
import SaasQuotation from "./Saas/Quotation/SaasQuotation";
import SaasQuotationProduct from "./Saas/Quotation/Product/SaasQuotationProduct";
import SaasReferralCommission from "./Saas/SaasReferralCommission/SaasReferralCommission";
import SaasSubscriptionLog from "./Saas/SaasSubscriptionLog/SaasSubscriptionLog";
import SaasWorkspace from "./Saas/SaasWorkspace/SaasWorkspace";
import SaasWorkspaceCrmStatus from "./Saas/SaasWorkspaceCrmStatus/SaasWorkspaceCrmStatus";
import TechWhatsAppMessage from "./Saas/Tech/WhatsAppMessage/TechWhatsAppMessage";
import GoogleCalendarAccount from "./Saas/GoogleCalendarAccount/GoogleCalendarAccount";
import GoogleCalendarSelection from "./Saas/GoogleCalendarAccount/GoogleCalendarSelection/GoogleCalendarSelection";
import TechCalendarEvent from "./Saas/Tech/CalendarEvent/TechCalendarEvent";
import TechCalendarEventGoogleLink from "./Saas/Tech/CalendarEvent/TechCalendarEventGoogleLink/TechCalendarEventGoogleLink";
import TechGoogleCalendarSyncLog from "./Saas/Tech/GoogleCalendarSyncLog/TechGoogleCalendarSyncLog";

// withActivityHooks agrega el registro de cambios (ActivityEvent) a las lists del CRM, equipo y planes.
export default withActivityHooks({
  ActivityEvent,
  ErrorIssue,
  BlockedIp,
  Notification,
  Ad,
  AdDailyStat,
  Animal,
  AnimalBreed,
  AnimalClaim,
  AdoptionApplication,
  AnimalComment,
  AnimalFavorite,
  AnimalLog,
  AnimalMultimedia,
  AnimalSighting,
  AnimalType,
  AnimalView,
  Donation,
  BlogSubscription,
  Cart,
  Category,
  ContactForm,
  MetaDataDeletionRequest,
  Order,
  PawAccount,
  PawTransaction,
  Payment,
  PaymentMethod,
  Pet,
  PetMultimedia,
  PetOwner,
  PetHealthRecord,
  PetHealthRecordAttachment,
  PetReminder,
  PetPlace,
  PetPlaceAppointment,
  PetPlaceLike,
  PetPlaceSearchArea,
  PetPlaceService,
  PetPlaceType,
  PetEvent,
  PetEventSession,
  PetEventMultimedia,
  PetEventInterest,
  Post,
  PostComment,
  PostFavorite,
  PostLike,
  PostView,
  Product,
  RescueOrganization,
  RescueOrganizationMember,
  PetTransfer,
  Review,
  Role,
  SaasCompany,
  SaasCompanyMonthlyLeadSync,
  SaasCompanyCreditPeriod,
  SaasCompanyCreditLedger,
  SaasCompanyDailyUsage,
  SaasCompanyNote,
  SaasCompanySubscription,
  SaasCompanyApp,
  // Kadesh POS (models/Pos/README.md)
  PosBranch,
  PosRegister,
  PosRole,
  PosStaff,
  PosCategory,
  PosBrand,
  PosProduct,
  PosVariant,
  PosBarcode,
  PosStock,
  PosStockMovement,
  PosShift,
  PosCashMovement,
  PosSale,
  PosSaleItem,
  PosPayment,
  PosCustomer,
  PosCustomerMovement,
  PosLoyaltyProgram,
  PosLoyaltyCard,
  PosLoyaltyEvent,
  PosAiScan,
  PosBusinessSettings,
  PosActivity,
  PosDevice,
  PosServiceAccount,
  PosServicePayment,
  PosCardProviderAccount,
  PosCardCharge,
  PosSaleReturn,
  SaasPayment,
  SaasPaymentMethod,
  SaasPlan,
  SaasCredit,
  SaasProject,
  SaasQuotation,
  SaasQuotationProduct,
  SaasReferralCommission,
  SaasSubscriptionLog,
  SaasWorkspace,
  SaasWorkspaceCrmStatus,
  Schedule,
  SocialMedia,
  StoreAddress,
  StoreBrand,
  StoreCategory,
  StoreCoupon,
  StoreCouponRedemption,
  StoreOrder,
  StoreOrderEvent,
  StoreOrderItem,
  StorePayment,
  StoreProduct,
  StoreProductImage,
  StoreProductReview,
  StoreProductVariant,
  StoreSettings,
  StoreShipment,
  StoreSubscription,
  StoreSubscriptionItem,
  StoreWishlistItem,
  SystemRelease,
  Tag,
  TechBusinessLead,
  TechFile,
  TechLeadSyncLog,
  TechAiCallLog,
  TechAiInsight,
  TechInegiEconomicActivity,
  TechInegiEstablishment,
  TechInegiGeoBoundary,
  TechInegiIndicator,
  TechInegiSyncLog,
  TechFollowUpTask,
  TechProposal,
  TechSalesActivity,
  TechTask,
  TechStatusBusinessLead,
  TechLeadStageChange,
  TechWhatsAppMessage,
  GoogleCalendarAccount,
  GoogleCalendarSelection,
  TechCalendarEvent,
  TechCalendarEventGoogleLink,
  TechGoogleCalendarSyncLog,
  TokenNotification,
  ContentReport,
  UserBlock,
  User,
  UserActivityDay,
  UserAuthLog,
  WishList,
});
