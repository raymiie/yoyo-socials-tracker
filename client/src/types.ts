export type PricingMode = 'distributed' | 'fixed';

export interface Payment {
  id: string;
  socialId: string;
  participantName: string;
  amount: number;
  paid: boolean;
  paidAt?: string;
  createdAt: string;
}

export interface SocialSummary {
  id: string;
  name: string;
  date: string;
  note?: string;
  /** Booking link players use to sign up and pay (served by the ybc Worker). */
  signupUrl?: string;
  participants: number;
  courtCostPerHour: number;
  tubesCostPerSession: number;
  tubesUsed: number;
  durationHours: number;
  pricingMode: PricingMode;
  fixedPrice?: number;
  totalCourtCost: number;
  totalTubesCost: number;
  totalCost: number;
  distributedCost: number;
  chargePerPerson: number;
  projectedRevenue: number;
  potentialProfit: number;
  collectedAmount: number;
  outstandingAmount: number;
  payments: Payment[];
}

export interface CreateSocialInput {
  name: string;
  date: string;
  note?: string;
  courtCostPerHour: number;
  tubesCostPerSession: number;
  tubesUsed: number;
  durationHours: number;
  pricingMode: PricingMode;
  fixedPrice?: number;
}

export interface UpdateSocialInput {
  note?: string;
  pricingMode?: PricingMode;
  fixedPrice?: number;
  syncUnpaidAmounts?: boolean;
}
