import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { loadEnv } from '@shopmaster/config';
import {
  createHash,
  timingSafeEqual,
  createSign,
  privateDecrypt,
  publicEncrypt,
  constants,
  randomBytes,
} from 'node:crypto';

/**
 * Bangladesh payment gateway clients (Phase 12) — official APIs only.
 * A subscription is activated ONLY after server-side verification here
 * (SSLCommerz validation API + IPN hash, bKash execute+query, Nagad
 * verify API). Browser callbacks alone never mark anything paid.
 * Without merchant credentials every initiate throws 503
 * GATEWAY_NOT_CONFIGURED. HTTP is behind GatewayHttp so tests can mock
 * gateway responses and prove the verification logic.
 */
export const GATEWAY_HTTP = 'GATEWAY_HTTP';
export interface GatewayHttp {
  postForm(url: string, form: Record<string, string>): Promise<any>;
  postJson(url: string, body: unknown, headers?: Record<string, string>): Promise<any>;
  getJson(url: string, headers?: Record<string, string>): Promise<any>;
}
@Injectable()
export class FetchGatewayHttp implements GatewayHttp {
  private async parse(res: Response) {
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return { raw: text, httpStatus: res.status };
    }
  }
  async postForm(url: string, form: Record<string, string>) {
    return this.parse(
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form),
        signal: AbortSignal.timeout(15_000),
      }),
    );
  }
  async postJson(url: string, body: unknown, headers: Record<string, string> = {}) {
    return this.parse(
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      }),
    );
  }
  async getJson(url: string, headers: Record<string, string> = {}) {
    return this.parse(
      await fetch(url, {
        headers: { Accept: 'application/json', ...headers },
        signal: AbortSignal.timeout(15_000),
      }),
    );
  }
}

export function gatewayNotConfigured(gateway: string): ServiceUnavailableException {
  return new ServiceUnavailableException({
    error: 'gateway_not_configured',
    message: `${gateway} is not configured. Set merchant credentials in environment settings; no payment was taken.`,
    gateway,
  });
}

export interface InitiateInput {
  tranId: string;
  amount: string;
  customerName: string;
  customerEmail: string;
  customerPhone?: string;
  productName: string;
}
export interface VerifiedPayment {
  ok: boolean;
  /** Gateway that produced this verification; settle binds it to the payment. */
  gateway?: string;
  gatewayTxnId?: string;
  amount?: string;
  currency?: string;
  raw: unknown;
  reason?: string;
}

/**
 * SSLCommerz IPN verify_sign, official library algorithm
 * (hash_validate_ipn): collect verify_key fields present in the POST,
 * add store_passwd=md5(store password) as a field, ksort by key, join
 * raw `key=value` pairs with &, md5 the string. Proven wrong in the
 * 2026-12-25 sandbox E2E (appended md5 + URL-encoded values never
 * matched a real gateway callback); the validation API call after
 * this check remains the authoritative server-side verification.
 */
export function verifySslCommerzHash(
  body: Record<string, unknown>,
  storePassword: string,
): boolean {
  const verifyKey = String(body.verify_key ?? '');
  const verifySign = String(body.verify_sign ?? '');
  if (!verifyKey || !verifySign) return false;
  const data: Record<string, string> = {};
  for (const key of verifyKey.split(',')) {
    if (key in body) data[key] = String(body[key] ?? '');
  }
  data.store_passwd = createHash('md5').update(storePassword).digest('hex');
  const hashString = Object.keys(data)
    .sort()
    .map((k) => `${k}=${data[k]!}`)
    .join('&');
  const expected = createHash('md5').update(hashString).digest('hex');
  // Phase 15: constant-time comparison of the callback signature.
  const a = Buffer.from(expected);
  const b = Buffer.from(verifySign);
  return a.length === b.length && timingSafeEqual(a, b);
}

function pem(key: string, kind: 'PUBLIC' | 'PRIVATE'): string {
  if (key.includes('BEGIN')) return key.replace(/\\n/g, '\n');
  const body =
    key
      .replace(/\s+/g, '')
      .match(/.{1,64}/g)
      ?.join('\n') ?? key;
  return `-----BEGIN ${kind} KEY-----\n${body}\n-----END ${kind} KEY-----`;
}
export function nagadEncrypt(plain: string, publicKey: string): string {
  return publicEncrypt(
    { key: pem(publicKey, 'PUBLIC'), padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(plain),
  ).toString('base64');
}
export function nagadDecrypt(cipherB64: string, privateKey: string): string {
  return privateDecrypt(
    { key: pem(privateKey, 'PRIVATE'), padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(cipherB64, 'base64'),
  ).toString('utf8');
}
export function nagadSign(plain: string, privateKey: string): string {
  const signer = createSign('RSA-SHA256');
  signer.update(plain);
  signer.end();
  return signer.sign(pem(privateKey, 'PRIVATE'), 'base64');
}

@Injectable()
export class GatewaysService {
  constructor(private readonly http: GatewayHttp) {}
  private env() {
    return loadEnv();
  }
  private callbacks() {
    const base = this.env().PUBLIC_API_URL.replace(/\/$/, '');
    return {
      sslSuccess: `${base}/api/v1/billing/callbacks/sslcommerz/success`,
      sslFail: `${base}/api/v1/billing/callbacks/sslcommerz/fail`,
      sslCancel: `${base}/api/v1/billing/callbacks/sslcommerz/fail`,
      sslIpn: `${base}/api/v1/billing/callbacks/sslcommerz/ipn`,
      bkash: `${base}/api/v1/billing/callbacks/bkash`,
      nagad: `${base}/api/v1/billing/callbacks/nagad`,
    };
  }
  configured(gateway: string): boolean {
    const e = this.env();
    if (gateway === 'SSLCOMMERZ')
      return Boolean(e.SSLCOMMERZ_STORE_ID && e.SSLCOMMERZ_STORE_PASSWORD);
    if (gateway === 'BKASH')
      return Boolean(e.BKASH_APP_KEY && e.BKASH_APP_SECRET && e.BKASH_USERNAME && e.BKASH_PASSWORD);
    if (gateway === 'NAGAD')
      return Boolean(e.NAGAD_MERCHANT_ID && e.NAGAD_PUBLIC_KEY && e.NAGAD_PRIVATE_KEY);
    return false;
  }

  async initiate(
    gateway: string,
    input: InitiateInput,
  ): Promise<{ redirectUrl: string; gatewayRef?: string; raw: unknown }> {
    if (!this.configured(gateway)) throw gatewayNotConfigured(gateway);
    if (gateway === 'SSLCOMMERZ') return this.sslInitiate(input);
    if (gateway === 'BKASH') return this.bkashInitiate(input);
    if (gateway === 'NAGAD') return this.nagadInitiate(input);
    throw gatewayNotConfigured(gateway);
  }

  // ---------------------------------------------------------- SSLCommerz
  private sslBase() {
    return this.env().SSLCOMMERZ_IS_SANDBOX
      ? 'https://sandbox.sslcommerz.com'
      : 'https://securepay.sslcommerz.com';
  }
  private async sslInitiate(input: InitiateInput) {
    const e = this.env();
    const cb = this.callbacks();
    const res = await this.http.postForm(`${this.sslBase()}/gwprocess/v4/api.php`, {
      store_id: e.SSLCOMMERZ_STORE_ID!,
      store_passwd: e.SSLCOMMERZ_STORE_PASSWORD!,
      total_amount: input.amount,
      currency: 'BDT',
      tran_id: input.tranId,
      success_url: cb.sslSuccess,
      fail_url: cb.sslFail,
      cancel_url: cb.sslCancel,
      ipn_url: cb.sslIpn,
      shipping_method: 'NO',
      product_name: input.productName,
      product_category: 'SaaS Subscription',
      product_profile: 'non-physical-goods',
      cus_name: input.customerName,
      cus_email: input.customerEmail,
      cus_add1: 'Dhaka',
      cus_city: 'Dhaka',
      cus_postcode: '1000',
      cus_country: 'Bangladesh',
      cus_phone: input.customerPhone || '01700000000',
    });
    if (res?.status !== 'SUCCESS' || !res?.GatewayPageURL) {
      throw new ServiceUnavailableException({
        error: 'gateway_initiate_failed',
        message: `SSLCommerz initiation failed: ${res?.failedreason ?? res?.status ?? 'unknown'}`,
      });
    }
    return { redirectUrl: res.GatewayPageURL as string, raw: res };
  }
  /** Server-side validation API + optional IPN hash. Never trust POST alone. */
  async sslVerify(body: Record<string, unknown>): Promise<VerifiedPayment & { tranId?: string }> {
    const e = this.env();
    if (!this.configured('SSLCOMMERZ')) throw gatewayNotConfigured('SSLCOMMERZ');
    if (body.verify_sign && !verifySslCommerzHash(body, e.SSLCOMMERZ_STORE_PASSWORD!)) {
      return { ok: false, gateway: 'SSLCOMMERZ', raw: body, reason: 'hash_mismatch', tranId: undefined };
    }
    const valId = String(body.val_id ?? '');
    if (!valId)
      return { ok: false, gateway: 'SSLCOMMERZ', raw: body, reason: 'missing_val_id', tranId: undefined };
    const q = new URLSearchParams({
      val_id: valId,
      store_id: e.SSLCOMMERZ_STORE_ID!,
      store_passwd: e.SSLCOMMERZ_STORE_PASSWORD!,
      format: 'json',
      v: '1',
    });
    const res = await this.http.getJson(
      `${this.sslBase()}/validator/api/validationserverAPI.php?${q}`,
    );
    const ok = res?.status === 'VALID' || res?.status === 'VALIDATED';
    return {
      ok,
      gateway: 'SSLCOMMERZ',
      raw: res,
      tranId: res?.tran_id,
      gatewayTxnId: res?.bank_tran_id ?? res?.val_id,
      amount: res?.amount,
      currency: res?.currency,
      reason: ok ? undefined : `status_${res?.status ?? 'unknown'}`,
    };
  }

  // --------------------------------------------------------------- bKash
  private bkashBase() {
    return this.env().BKASH_IS_SANDBOX
      ? 'https://tokenized.sandbox.bka.sh/v1.2.0-beta'
      : 'https://tokenized.pay.bka.sh/v1.2.0-beta';
  }
  private async bkashToken(): Promise<string> {
    const e = this.env();
    const res = await this.http.postJson(
      `${this.bkashBase()}/tokenized/checkout/token/grant`,
      { app_key: e.BKASH_APP_KEY, app_secret: e.BKASH_APP_SECRET },
      { username: e.BKASH_USERNAME!, password: e.BKASH_PASSWORD! },
    );
    if (!res?.id_token)
      throw new ServiceUnavailableException({
        error: 'gateway_auth_failed',
        message: 'bKash token grant failed',
      });
    return res.id_token as string;
  }
  private async bkashInitiate(input: InitiateInput) {
    const e = this.env();
    const token = await this.bkashToken();
    const res = await this.http.postJson(
      `${this.bkashBase()}/tokenized/checkout/create`,
      {
        mode: '0011',
        payerReference: input.customerPhone || input.customerEmail,
        callbackURL: this.callbacks().bkash,
        amount: input.amount,
        currency: 'BDT',
        intent: 'sale',
        merchantInvoiceNumber: input.tranId,
      },
      { Authorization: `Bearer ${token}`, 'X-APP-Key': e.BKASH_APP_KEY! },
    );
    if (!res?.bkashURL || !res?.paymentID) {
      throw new ServiceUnavailableException({
        error: 'gateway_initiate_failed',
        message: `bKash create failed: ${res?.statusMessage ?? res?.errorMessage ?? 'unknown'}`,
      });
    }
    return { redirectUrl: res.bkashURL as string, gatewayRef: res.paymentID as string, raw: res };
  }
  /** Callback carries paymentID+status; we execute then query server-side. */
  async bkashVerify(paymentId: string): Promise<VerifiedPayment & { tranId?: string }> {
    const e = this.env();
    if (!this.configured('BKASH')) throw gatewayNotConfigured('BKASH');
    const token = await this.bkashToken();
    const headers = { Authorization: `Bearer ${token}`, 'X-APP-Key': e.BKASH_APP_KEY! };
    let res = await this.http.postJson(
      `${this.bkashBase()}/tokenized/checkout/execute`,
      { paymentID: paymentId },
      headers,
    );
    if (res?.transactionStatus !== 'Completed') {
      res = await this.http.postJson(
        `${this.bkashBase()}/tokenized/checkout/payment/status`,
        { paymentID: paymentId },
        headers,
      );
    }
    const ok = res?.transactionStatus === 'Completed';
    return {
      ok,
      gateway: 'BKASH',
      raw: res,
      tranId: res?.merchantInvoiceNumber,
      gatewayTxnId: res?.trxID ?? paymentId,
      amount: res?.amount,
      currency: res?.currency,
      reason: ok
        ? undefined
        : `status_${res?.transactionStatus ?? res?.statusMessage ?? 'unknown'}`,
    };
  }

  // --------------------------------------------------------------- Nagad
  private nagadBase() {
    return this.env().NAGAD_IS_SANDBOX
      ? 'http://sandbox.mynagad.com:10080/remote-payment-gateway-1.0/api/dfs'
      : 'https://api.mynagad.com/api/dfs';
  }
  private nagadDateTime() {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }
  private async nagadInitiate(input: InitiateInput) {
    const e = this.env();
    const dateTime = this.nagadDateTime();
    const challenge = randomBytes(20).toString('hex');
    const sensitivePlain = JSON.stringify({
      merchantId: e.NAGAD_MERCHANT_ID,
      datetime: dateTime,
      orderId: input.tranId,
      challenge,
    });
    const init = await this.http.postJson(
      `${this.nagadBase()}/check-out/initialize/${e.NAGAD_MERCHANT_ID}/${input.tranId}`,
      {
        dateTime,
        sensitiveData: nagadEncrypt(sensitivePlain, e.NAGAD_PUBLIC_KEY!),
        signature: nagadSign(sensitivePlain, e.NAGAD_PRIVATE_KEY!),
      },
      { 'X-KM-Api-Version': 'v-0.2.0', 'X-KM-IP-V4': '127.0.0.1', 'X-KM-Client-Type': 'PC_WEB' },
    );
    if (!init?.sensitiveData)
      throw new ServiceUnavailableException({
        error: 'gateway_initiate_failed',
        message: `Nagad initialize failed: ${init?.message ?? init?.reason ?? 'unknown'}`,
      });
    const decrypted = JSON.parse(nagadDecrypt(init.sensitiveData, e.NAGAD_PRIVATE_KEY!)) as {
      paymentReferenceId: string;
      challenge: string;
    };
    const completePlain = JSON.stringify({
      merchantId: e.NAGAD_MERCHANT_ID,
      orderId: input.tranId,
      currencyCode: '050',
      amount: input.amount,
      challenge: decrypted.challenge,
    });
    const complete = await this.http.postJson(
      `${this.nagadBase()}/check-out/complete/${decrypted.paymentReferenceId}`,
      {
        sensitiveData: nagadEncrypt(completePlain, e.NAGAD_PUBLIC_KEY!),
        signature: nagadSign(completePlain, e.NAGAD_PRIVATE_KEY!),
        merchantCallbackURL: this.callbacks().nagad,
      },
      { 'X-KM-Api-Version': 'v-0.2.0', 'X-KM-IP-V4': '127.0.0.1', 'X-KM-Client-Type': 'PC_WEB' },
    );
    if (!complete?.callBackUrl)
      throw new ServiceUnavailableException({
        error: 'gateway_initiate_failed',
        message: `Nagad complete failed: ${complete?.message ?? complete?.reason ?? 'unknown'}`,
      });
    return {
      redirectUrl: complete.callBackUrl as string,
      gatewayRef: decrypted.paymentReferenceId,
      raw: { paymentReferenceId: decrypted.paymentReferenceId },
    };
  }
  async nagadVerify(paymentRefId: string): Promise<VerifiedPayment & { tranId?: string }> {
    if (!this.configured('NAGAD')) throw gatewayNotConfigured('NAGAD');
    const res = await this.http.getJson(`${this.nagadBase()}/verify/payment/${paymentRefId}`, {
      'X-KM-Api-Version': 'v-0.2.0',
      'X-KM-IP-V4': '127.0.0.1',
      'X-KM-Client-Type': 'PC_WEB',
    });
    const ok = res?.status === 'Success';
    return {
      ok,
      gateway: 'NAGAD',
      raw: res,
      tranId: res?.orderId,
      gatewayTxnId: res?.issuerPaymentRefNo ?? paymentRefId,
      amount: res?.amount,
      currency: 'BDT',
      reason: ok ? undefined : `status_${res?.status ?? 'unknown'}`,
    };
  }
}
