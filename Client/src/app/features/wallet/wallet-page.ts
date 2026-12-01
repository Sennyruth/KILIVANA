import { CurrencyPipe, DatePipe } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { Auth } from '../../core/services/auth';
import {
  WalletDashboard,
  WalletService,
  WalletTransaction,
  WithdrawalRecord,
} from '../../core/services/wallet';

@Component({
  selector: 'app-wallet-page',
  imports: [CurrencyPipe, DatePipe, MatIconModule],
  templateUrl: './wallet-page.html',
  styleUrl: './wallet-page.scss',
})
export class WalletPage implements OnInit {
  private readonly auth = inject(Auth);
  private readonly walletService = inject(WalletService);
  protected readonly isSupplier = this.auth.isSupplier;
  protected readonly accountType = computed(() => this.isSupplier() ? 'Supplier' : 'Farmer');
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly actionMessage = signal<string | null>(null);
  protected readonly dashboard = signal<WalletDashboard | null>(null);
  protected readonly selectedTransaction = signal<WalletTransaction | null>(null);
  protected readonly withdrawalDialog = signal(false);
  protected readonly withdrawalStage = signal<'form' | 'review' | 'submitted'>('form');
  protected readonly mpesaPhone = signal('');
  protected readonly phoneTouched = signal(false);
  protected readonly withdrawalAmount = signal('');
  protected readonly submittingWithdrawal = signal(false);
  protected readonly actionError = signal<string | null>(null);

  protected readonly summary = computed(() => this.dashboard()?.summary ?? null);
  protected readonly transactions = computed(() => [...(this.dashboard()?.transactions ?? [])]
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)));
  protected readonly withdrawals = computed(() => [...(this.dashboard()?.withdrawals ?? [])]
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)));
  protected readonly eligibility = computed(() => this.dashboard()?.eligibility ?? null);
  protected readonly pendingWithdrawal = computed(() => this.withdrawals().some((payout) =>
    ['PENDING', 'APPROVED', 'PROCESSING'].includes(payout.status),
  ));
  protected readonly canWithdraw = computed(() => {
    const summary = this.summary();
    const eligibility = this.eligibility();
    return !!summary && !!eligibility
      && eligibility.can_withdraw
      && !this.pendingWithdrawal()
      && Math.min(summary.availableBalance, eligibility.available_balance) >= eligibility.min_withdrawal;
  });
  protected readonly validMpesaPhone = computed(() =>
    /^254(?:7\d{8}|1\d{8}|11\d{7})$/.test(normalizeMpesaPhone(this.mpesaPhone())),
  );
  protected readonly normalizedMpesaPhone = computed(() => normalizeMpesaPhone(this.mpesaPhone()));
  protected readonly showMpesaPhoneError = computed(() => this.phoneTouched() && !this.validMpesaPhone());
  protected readonly withdrawalAmountError = computed(() => {
    const raw = this.withdrawalAmount();
    if (!raw) return null;
    const amount = Number(raw);
    const eligibility = this.eligibility();
    const summary = this.summary();
    if (!Number.isFinite(amount)) return 'Enter a valid withdrawal amount.';
    if (eligibility && amount < eligibility.min_withdrawal) return `Minimum withdrawal is KES ${eligibility.min_withdrawal}.`;
    if (eligibility && amount > eligibility.max_withdrawal) return `Maximum withdrawal is KES ${eligibility.max_withdrawal}.`;
    if (summary && amount > summary.availableBalance) return 'The amount exceeds your available balance.';
    return null;
  });
  protected readonly validWithdrawalAmount = computed(() => {
    const amount = Number(this.withdrawalAmount());
    const summary = this.summary();
    const eligibility = this.eligibility();
    return Number.isFinite(amount) && !!summary && !!eligibility
      && amount >= eligibility.min_withdrawal
      && amount <= eligibility.max_withdrawal
      && amount <= summary.availableBalance;
  });

  ngOnInit(): void {
    this.loadWallet();
  }

  protected loadWallet(): void {
    this.loading.set(true);
    this.error.set(null);
    this.walletService.loadDashboard().subscribe({
      next: (dashboard) => {
        this.dashboard.set(dashboard);
        this.loading.set(false);
      },
      error: (cause: unknown) => {
        this.error.set(cause instanceof Error ? cause.message : 'Could not load wallet data. Please try again.');
        this.loading.set(false);
      },
    });
  }

  protected openWithdrawalDialog(): void {
    if (!this.canWithdraw()) return;
    this.withdrawalStage.set('form');
    this.withdrawalAmount.set('');
    this.mpesaPhone.set('');
    this.phoneTouched.set(false);
    this.actionError.set(null);
    this.withdrawalDialog.set(true);
  }

  protected reviewWithdrawal(): void {
    if (!this.validMpesaPhone()) {
      this.actionError.set('Enter a valid Safaricom number, such as 0712345678.');
      return;
    }
    if (this.validWithdrawalAmount()) this.withdrawalStage.set('review');
  }

  protected submitWithdrawal(): void {
    if (!this.canWithdraw() || !this.validWithdrawalAmount()) return;
    if (!this.validMpesaPhone()) return;
    this.submittingWithdrawal.set(true);
    this.actionError.set(null);
    this.walletService.requestWithdrawal({
      amount: Number(this.withdrawalAmount()),
      mpesaPhone: normalizeMpesaPhone(this.mpesaPhone()),
    }).subscribe({
      next: (payout) => {
        this.submittingWithdrawal.set(false);
        this.withdrawalStage.set('submitted');
        this.actionMessage.set(`Withdrawal request ${payout.reference || `#${payout.id}`} submitted for approval.`);
        this.loadWallet();
      },
      error: (cause: unknown) => {
        this.submittingWithdrawal.set(false);
        this.actionError.set(errorMessage(cause, 'Could not submit the withdrawal request.'));
      },
    });
  }

  protected closeDialogs(): void {
    this.withdrawalDialog.set(false);
    this.actionError.set(null);
  }

  protected setMpesaPhone(event: Event): void {
    this.mpesaPhone.set((event.target as HTMLInputElement).value);
    this.actionError.set(null);
  }

  protected markPhoneTouched(): void {
    this.phoneTouched.set(true);
  }

  protected setWithdrawalAmount(event: Event): void {
    this.withdrawalAmount.set((event.target as HTMLInputElement).value);
    this.actionError.set(null);
  }

  protected transactionLabel(transaction: WalletTransaction): string {
    const labels: Record<string, string> = {
      SALE_CREDIT: 'Sale credit',
      COMMISSION_DEDUCTION: 'Platform commission',
      PENDING_TO_AVAILABLE: 'Funds released',
      WITHDRAWAL_REQUEST: 'Withdrawal requested',
      WITHDRAWAL_SUCCESS: 'Withdrawal paid',
      WITHDRAWAL_REVERSAL: 'Withdrawal reversed',
      REFUND: 'Refund',
      ADJUSTMENT: 'Balance adjustment',
    };
    return labels[transaction.transactionType] ?? transaction.transactionType.replaceAll('_', ' ');
  }

  protected transactionIsDebit(transaction: WalletTransaction): boolean {
    return ['COMMISSION_DEDUCTION', 'WITHDRAWAL_REQUEST', 'WITHDRAWAL_SUCCESS', 'REFUND'].includes(transaction.transactionType);
  }

  protected withdrawalStatusLabel(status: string): string {
    const labels: Record<string, string> = {
      PENDING: 'Pending approval', APPROVED: 'Approved', PROCESSING: 'Processing', PAID: 'Paid',
      FAILED: 'Failed', REJECTED: 'Rejected', ON_HOLD: 'On hold', REVERSED: 'Reversed',
    };
    return labels[status] ?? status;
  }

  protected statusClass(status: string): string {
    const normalized = status.toUpperCase();
    if (['PAID', 'COMPLETED', 'VERIFIED'].includes(normalized)) return 'wallet-status wallet-status--green';
    if (['PENDING', 'APPROVED', 'PROCESSING', 'ON_HOLD', 'UNVERIFIED'].includes(normalized)) return 'wallet-status';
    if (['FAILED', 'REJECTED', 'REVERSED'].includes(normalized)) return 'wallet-status wallet-status--gray';
    return 'wallet-status wallet-status--blue';
  }

  protected showTransaction(transaction: WalletTransaction): void {
    this.selectedTransaction.set(transaction);
  }

  protected closeTransaction(): void {
    this.selectedTransaction.set(null);
  }
}

function normalizeMpesaPhone(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (digits.startsWith('254')) return digits;
  if (digits.startsWith('0')) return `254${digits.slice(1)}`;
  return `254${digits}`;
}

function errorMessage(cause: unknown, fallback: string): string {
  if (cause && typeof cause === 'object' && 'error' in cause) {
    const response = (cause as { error?: unknown }).error;
    if (typeof response === 'string' && response.trim()) return response;
    if (response && typeof response === 'object') {
      const body = response as Record<string, unknown>;
      const detail = body['error'] && typeof body['error'] === 'object'
        ? body['error'] as Record<string, unknown>
        : null;
      for (const message of [body['message'], detail?.['message'], detail?.['details']]) {
        if (typeof message === 'string' && message.trim()) return message;
      }
      const validation = body['errors'] ?? detail?.['errors'];
      if (Array.isArray(validation)) return validation.map(String).filter(Boolean).join(' ');
      if (validation && typeof validation === 'object') {
        const messages = Object.entries(validation as Record<string, unknown>)
          .map(([field, message]) => `${field}: ${Array.isArray(message) ? message.join(', ') : String(message)}`)
          .filter(Boolean);
        if (messages.length) return messages.join(' ');
      }
    }
  }
  if (cause instanceof Error) return cause.message;
  return fallback;
}
