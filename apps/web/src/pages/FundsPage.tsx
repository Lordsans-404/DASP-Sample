import { useState } from 'react';
import { INDORAXX_CONFIG } from '@indoraxx/shared';

type Direction = 'DEPOSIT' | 'WITHDRAW';

function parseAmount(value: string): number {
  const amount = Number(value.replace(',', '.'));
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

export function FundsPage() {
  const [direction, setDirection] = useState<Direction>('DEPOSIT');
  const [amount, setAmount] = useState('');

  const sourceAmount = parseAmount(amount);
  const isDeposit = direction === 'DEPOSIT';

  const receivedAmount = isDeposit
    ? sourceAmount / INDORAXX_CONFIG.conversion.idrPerUsdc
    : sourceAmount * INDORAXX_CONFIG.conversion.idrPerUsdc;

  return (
    <section>
      <div className="page-heading">
        <p className="page-kicker">INDORAX</p>
        <h1>Funds</h1>
        <p>Convert between your IDR and USDC balances.</p>
      </div>

      <article className="conversion-panel">
        <div className="segmented-control">
          <button
            type="button"
            className={isDeposit ? 'segment segment-active' : 'segment'}
            onClick={() => {
              setDirection('DEPOSIT');
              setAmount('');
            }}
          >
            Deposit
          </button>

          <button
            type="button"
            className={!isDeposit ? 'segment segment-active' : 'segment'}
            onClick={() => {
              setDirection('WITHDRAW');
              setAmount('');
            }}
          >
            Withdraw
          </button>
        </div>

        <div className="conversion-direction">
          <strong>{isDeposit ? 'IDR to USDC' : 'USDC to IDR'}</strong>
          <span>
            {isDeposit
              ? 'Convert your IDR balance into USDC.'
              : 'Convert your USDC balance into IDR.'}
          </span>
        </div>

        <label className="field">
          <span>You pay</span>
          <div className="amount-input">
            <input
              value={amount}
              inputMode="decimal"
              placeholder="0"
              onChange={(event) => setAmount(event.target.value)}
            />
            <strong>{isDeposit ? 'IDR' : 'USDC'}</strong>
          </div>
        </label>

        <dl className="quote-summary">
          <div>
            <dt>Rate</dt>
            <dd>
              1 USDC ={' '}
              {INDORAXX_CONFIG.conversion.idrPerUsdc.toLocaleString('id-ID')}{' '}
              IDR
            </dd>
          </div>
          <div>
            <dt>Fee</dt>
            <dd>0</dd>
          </div>
          <div className="receive-row">
            <dt>You receive</dt>
            <dd>
              {isDeposit
                ? `${receivedAmount.toLocaleString('id-ID', {
                    maximumFractionDigits: 6
                  })} USDC`
                : `${receivedAmount.toLocaleString('id-ID')} IDR`}
            </dd>
          </div>
        </dl>

        <button type="button" className="primary-button" disabled>
          Conversion is not active yet
        </button>
      </article>
    </section>
  );
}
