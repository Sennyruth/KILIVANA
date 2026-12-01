import { Injectable, inject } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Observable, catchError, forkJoin, map, of, throwError, timeout } from 'rxjs';
import { ApiEndpoints } from '../../shared/api.config';
import { ApiResponse } from '../../shared/api-response';
import { HttpService } from './http';

export interface WalletSummary {
  walletExists: boolean;
  pendingBalance: number;
  availableBalance: number;
  processingBalance: number;
  totalBalance: number;
  totalPaid: number;
  totalEarned: number;
  status: string;
  transactionCount: number;
}

export interface WalletTransaction {
  id: number;
  orderId: number | null;
  transactionType: string;
  amount: number;
  status: string;
  reference: string | null;
  description: string | null;
  balanceAfter: number;
  pendingBalanceAfter: number;
  availableBalanceAfter: number;
  processingBalanceAfter: number;
  createdAt: string;
}

export interface WithdrawalRecord {
  id: number;
  amount: number;
  payoutAccountId: number | null;
  payoutMethod: string;
  destinationSnapshot: string | null;
  status: string;
  reference: string | null;
  mpesaReceiptNumber: string | null;
  rejectionReason: string | null;
  createdAt: string;
  paidAt: string | null;
}

export interface WithdrawalEligibility {
  available_balance: number;
  min_withdrawal: number;
  max_withdrawal: number;
  has_verified_account: boolean;
  can_withdraw: boolean;
}

export interface WalletDashboard {
  summary: WalletSummary;
  transactions: WalletTransaction[];
  withdrawals: WithdrawalRecord[];
  eligibility: WithdrawalEligibility;
}

export interface WithdrawalRequest {
  amount: number;
  mpesaPhone: string;
}

@Injectable({ providedIn: 'root' })
export class WalletService {
  private readonly http = inject(HttpService);

  loadDashboard(): Observable<WalletDashboard> {
    return forkJoin({
      summary: this.getOrDefault<WalletSummary>(ApiEndpoints.WALLET.SUMMARY, emptySummary()),
      transactions: this.getOrDefault<WalletTransaction[]>(ApiEndpoints.WALLET.TRANSACTIONS, []),
      withdrawals: this.http.get<WithdrawalRecord[]>(ApiEndpoints.WALLET.WITHDRAWALS),
      eligibility: this.getOrDefault<WithdrawalEligibility>(ApiEndpoints.WALLET.WITHDRAWAL_ELIGIBILITY, emptyEligibility()),
    }).pipe(
      timeout({ first: 30_000 }),
      map(({ summary, transactions, withdrawals, eligibility }) => {
        const summaryData = requireResponseData(summary, 'wallet summary');
        const transactionData = requireResponseData(transactions, 'wallet transactions');
        const withdrawalData = requireResponseData(withdrawals, 'withdrawal history');
        const eligibilityData = requireResponseData(eligibility, 'withdrawal eligibility');
        return {
          summary: normalizeSummary(summaryData),
          transactions: normalizeList(transactionData, normalizeTransaction),
          withdrawals: normalizeList(withdrawalData, normalizeWithdrawal),
          eligibility: normalizeEligibility(eligibilityData),
        };
      }),
      catchError((cause: unknown) => {
        if (cause instanceof Error && cause.name === 'TimeoutError') {
          return throwError(() => new Error('Wallet data took too long to load. Check your connection and try again.'));
        }
        return throwError(() => cause);
      }),
    );
  }

  requestWithdrawal(request: WithdrawalRequest): Observable<WithdrawalRecord> {
    return this.http.post<unknown>(ApiEndpoints.WALLET.CREATE_WITHDRAWAL, request).pipe(
      map((response) => {
        if (!response.success || !response.data) throw new Error(response.message || 'Could not submit the withdrawal request.');
        const payout = normalizeWithdrawal(response.data);
        if (!payout) throw new Error('The backend returned an invalid withdrawal request.');
        return payout;
      }),
    );
  }

  private getOrDefault<T>(url: string, fallback: T): Observable<ApiResponse<T>> {
    return this.http.get<T>(url).pipe(catchError((error: unknown) => {
      if (error instanceof HttpErrorResponse && error.status === 404) {
        return of({ success: true, data: fallback } as ApiResponse<T>);
      }
      return throwError(() => error);
    }));
  }
}

function emptySummary(): WalletSummary {
  return { walletExists: false, pendingBalance: 0, availableBalance: 0, processingBalance: 0, totalBalance: 0, totalPaid: 0, totalEarned: 0, status: 'ACTIVE', transactionCount: 0 };
}

function emptyEligibility(): WithdrawalEligibility {
  return { available_balance: 0, min_withdrawal: 100, max_withdrawal: 70_000, has_verified_account: false, can_withdraw: false };
}

function normalizeSummary(value: unknown): WalletSummary {
  const record = asRecord(value);
  const source = asRecord(record['summary'] ?? record['wallet'] ?? value);
  return {
    walletExists: source['walletExists'] !== false,
    pendingBalance: numberValue(source['pendingBalance'] ?? source['pending_balance']),
    availableBalance: numberValue(source['availableBalance'] ?? source['available_balance']),
    processingBalance: numberValue(source['processingBalance'] ?? source['processing_balance']),
    totalBalance: numberValue(source['totalBalance'] ?? source['total_balance']),
    totalPaid: numberValue(source['totalPaid'] ?? source['total_paid']),
    totalEarned: numberValue(source['totalEarned'] ?? source['total_earned']),
    status: stringValue(source['status']) || 'ACTIVE',
    transactionCount: numberValue(source['transactionCount'] ?? source['transaction_count']),
  };
}

function requireResponseData<T>(response: ApiResponse<T>, label: string): T {
  if (!response.success) {
    throw new Error(response.message || `The backend could not load ${label}.`);
  }
  if (response.data === null || response.data === undefined) {
    throw new Error(`The backend returned no ${label} data.`);
  }
  return response.data;
}

function normalizeEligibility(value: unknown): WithdrawalEligibility {
  const source = asRecord(value);
  return {
    available_balance: numberValue(source['available_balance'] ?? source['availableBalance']),
    min_withdrawal: numberValue(source['min_withdrawal'] ?? source['minWithdrawal'], 100),
    max_withdrawal: numberValue(source['max_withdrawal'] ?? source['maxWithdrawal'], 70_000),
    has_verified_account: source['has_verified_account'] === true || source['hasVerifiedAccount'] === true,
    can_withdraw: source['can_withdraw'] === true || source['canWithdraw'] === true,
  };
}

function normalizeTransaction(value: unknown): WalletTransaction | null {
  const source = asRecord(value);
  const id = numberOrNull(source['id']);
  if (id === null) return null;
  return {
    id,
    orderId: numberOrNull(source['orderId']),
    transactionType: stringValue(source['transactionType']).toUpperCase(),
    amount: numberValue(source['amount']),
    status: stringValue(source['status']).toUpperCase(),
    reference: nullableString(source['reference']),
    description: nullableString(source['description']),
    balanceAfter: numberValue(source['balanceAfter']),
    pendingBalanceAfter: numberValue(source['pendingBalanceAfter']),
    availableBalanceAfter: numberValue(source['availableBalanceAfter']),
    processingBalanceAfter: numberValue(source['processingBalanceAfter']),
    createdAt: stringValue(source['createdAt']),
  };
}

function normalizeWithdrawal(value: unknown): WithdrawalRecord | null {
  const source = asRecord(value);
  const id = numberOrNull(source['id']);
  if (id === null) return null;
  return {
    id,
    amount: numberValue(source['amount']),
    payoutAccountId: numberOrNull(source['payoutAccountId']),
    payoutMethod: stringValue(source['payoutMethod']).toUpperCase(),
    destinationSnapshot: nullableString(source['destinationSnapshot']),
    status: stringValue(source['status']).toUpperCase(),
    reference: nullableString(source['reference']),
    mpesaReceiptNumber: nullableString(source['mpesaReceiptNumber']),
    rejectionReason: nullableString(source['rejectionReason']),
    createdAt: stringValue(source['createdAt']),
    paidAt: nullableString(source['paidAt']),
  };
}

function normalizeList<T>(value: unknown, normalize: (item: unknown) => T | null): T[] {
  return Array.isArray(value) ? value.map(normalize).filter((item): item is T => item !== null) : [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function numberValue(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

function numberOrNull(value: unknown): number | null {
  const parsed = numberValue(value, Number.NaN);
  return Number.isFinite(parsed) ? parsed : null;
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
