/**
 * src/web/features/map-v2/model/index.ts —— 探索地图 V2 纯函数模型统一出口
 */

export type {
  BlockedInfo,
  BlocksChipInfo,
  CardActionGate,
  CardActionGateProps,
  CardActionKey,
  CardActionKind,
  CardTagItem,
  CardTicketRef,
  ContainerKind,
  FeedState,
  IssueCardProps,
  MapDetailCards,
  MapDetailPageInputs,
  MapDetailPageModel,
  MapProfile,
  MapProfileFeedSegment,
  MapRowContent,
  MapRowLike,
  MapTicketRow,
  MapTicketStats,
  MapTicketsBucket,
  SourceActionKind,
  TicketBoard,
  TicketBoardCounts,
  TicketCardFacts,
  TicketCardHandlers,
  TicketCardStatus,
  TicketFactsContext,
  TicketFactsEnv,
  TicketFeed,
} from './mapDetailTypes.js'

export {
  MAP_PROFILE_CAPPED_LIMIT,
  containerKindOfRow,
  mapErrorTextOf,
  mapFeedSegmentsOf,
  mapProfileOf,
  mapProgressPercentOf,
} from './mapProfile.js'

export { ticketFeedOf } from './ticketFeed.js'

export {
  CARD_ACTION_BY_SOURCE,
  CARD_STATUS_COPY_KEY,
  cardActionOf,
  detailTopGate,
  rowCardIdOf,
  ticketCardFactsOf,
  ticketCardStatusOf,
  ticketFactsContextOf,
  ticketLabelNamesOf,
  ticketNumberOf,
  ticketTypeOf,
  updatedTextOf,
} from './ticketCardFacts.js'

export {
  boardCountsOf,
  orderClosedTickets,
  orderOpenTickets,
  orderTicketBoard,
} from './ticketBoard.js'

export {
  cardPropsListOf,
  cardPropsOf,
} from './cardPropsOf.js'

export { mapDetailPageModelOf } from './mapDetailPageModel.js'
