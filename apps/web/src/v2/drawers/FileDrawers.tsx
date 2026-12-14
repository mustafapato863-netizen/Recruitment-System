import { ConfiguredStagePage } from './ConfiguredStagePage';
import type React from 'react';
import { DRAWER_KEYS, errorText, type DrawerKey, type DrawerProps } from './fileDrawerShared';
import { ScreenDrawer } from './ScreenStageDrawer';
import { ScheduleDrawer, ScorecardDrawer, cairoIso } from './InterviewStageDrawers';
import { AnswerDrawer, OfferDraftDrawer, SendOfferDrawer, WaitingDrawer, sentBack } from './OfferStageDrawers';
import { PreHireDrawer, RejectDrawer } from './PreHireAndExitDrawers';

export {
  DRAWER_KEYS,
  errorText,
  ScreenDrawer,
  cairoIso,
  ScheduleDrawer,
  ScorecardDrawer,
  sentBack,
  OfferDraftDrawer,
  WaitingDrawer,
  SendOfferDrawer,
  AnswerDrawer,
  PreHireDrawer,
  RejectDrawer,
  type DrawerKey,
  type DrawerProps,
};

export const DRAWERS: Record<DrawerKey, (p: DrawerProps) => React.ReactElement> = {
  stage: ConfiguredStagePage,
  screen: ScreenDrawer,
  schedule: ScheduleDrawer,
  scorecard: ScorecardDrawer,
  offer: OfferDraftDrawer,
  waiting: WaitingDrawer,
  send: SendOfferDrawer,
  answer: AnswerDrawer,
  prehire: PreHireDrawer,
  reject: RejectDrawer,
};
