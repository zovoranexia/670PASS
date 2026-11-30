import { Inject, Injectable, Logger } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { APP_CONFIG, type AppConfig } from '../config/env.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

/** SMTP is optional: without `SMTP_URL` the digest simply is not e-mailed (in-app alerts still work). */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  /** Replaceable in tests (e.g. nodemailer's `jsonTransport`). */
  transport: Pick<Transporter, 'sendMail'> | null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.transport = config.smtpUrl ? createTransport(config.smtpUrl) : null;
  }

  get enabled(): boolean {
    return this.transport !== null;
  }

  /** Returns false (and logs) instead of throwing: a mail outage must never fail the daily job. */
  async send(message: MailMessage): Promise<boolean> {
    if (!this.transport) return false;
    try {
      await this.transport.sendMail({
        from: this.config.smtpFrom,
        to: message.to,
        subject: message.subject,
        text: message.text,
      });
      return true;
    } catch (error) {
      this.logger.warn(`E-mail to ${message.to} failed: ${(error as Error).message}`);
      return false;
    }
  }
}
