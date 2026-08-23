import type { Metadata } from 'next'
import Link from 'next/link'
import { BUSINESS } from '@/lib/constants'
import { IconArrowLeft } from '@/components/marketing/icons'

export const metadata: Metadata = {
  title: 'Privacy notice',
  description:
    'How Exeller Computer handles website chat, optional voice input and the details you give when booking a repair.',
  alternates: { canonical: '/privacy' },
}

const sectionHeading = 'text-lg font-black text-slate-950'
const link = 'font-bold text-brand-700 hover:text-brand-900'

export default function PrivacyPage() {
  return (
    <div className="bg-slate-50 py-12 sm:py-16">
      <article className="container mx-auto max-w-3xl rounded-3xl bg-white px-6 py-8 shadow-sm ring-1 ring-slate-200 sm:px-10 sm:py-12">
        <Link href="/" className="text-sm font-bold text-brand-700 hover:text-brand-900">
          <IconArrowLeft className="mr-1.5 inline h-3.5 w-3.5 align-[-2px]" />
          Back to Exeller Computer
        </Link>
        <p className="mt-8 text-sm font-bold uppercase tracking-[0.16em] text-brand-700">Privacy notice</p>
        <h1 className="mt-3 text-3xl font-black tracking-tight text-slate-950">
          What we collect on this website, and why.
        </h1>
        <p className="mt-4 text-sm leading-7 text-slate-600">
          This covers the two things you can do here that involve your data: chatting with Exeller Assist, and booking a
          repair. {BUSINESS.name} is the data fiduciary for both.
        </p>

        <div className="mt-10 space-y-8 text-sm leading-7 text-slate-700">
          <section>
            <h2 className={sectionHeading}>Booking a repair</h2>
            <p className="mt-2">
              When you request a slot we collect your <strong className="font-bold text-slate-900">name</strong> and{' '}
              <strong className="font-bold text-slate-900">mobile number</strong>, what is wrong with the device, and the
              window you chose. Your email is optional. If you ask for pickup and drop or an on-site visit, we also
              collect your <strong className="font-bold text-slate-900">address, locality and pincode</strong>, because a
              technician cannot reach you without them — a walk-in booking never asks for an address.
            </p>
            <p className="mt-3">
              We use these details only to run the repair: to confirm or move your slot, tell you the diagnosis and the
              cost, get your approval before any work, and let you know when the device is ready. Confirmation and
              updates go by phone or WhatsApp to the number you gave.
            </p>
          </section>

          <section>
            <h2 className={sectionHeading}>Consent is itemised, not bundled</h2>
            <p className="mt-2">
              The booking form asks separately for the two things we might use your number for. The first — contacting
              you about this repair — is required, because we cannot service a device without being able to reach you
              about it. The second — service reminders and offers — is optional, and declining it does not affect your
              booking or the price you pay.
            </p>
            <p className="mt-3">
              You can withdraw marketing consent at any time by replying <span className="font-mono text-xs">STOP</span>{' '}
              on WhatsApp, telling us on a call, or emailing{' '}
              <a className={link} href={`mailto:${BUSINESS.email}`}>
                {BUSINESS.email}
              </a>
              . We record when it changes. Withdrawing marketing consent does not delete the repair record itself, which
              we keep for the reasons below.
            </p>
          </section>

          <section>
            <h2 className={sectionHeading}>How long we keep it</h2>
            <p className="mt-2">
              A booking that was cancelled or that you did not attend has served its purpose once it is closed. We
              anonymise those records after about six months — the name, number, address and description are removed and
              only the anonymous slot record remains, so our capacity planning still works without holding your details.
            </p>
            <p className="mt-3">
              A booking that became an actual repair is kept with the job, the invoice and the warranty. Indian tax rules
              require us to retain invoice records, so we cannot delete those on request; we keep them for as long as the
              law requires and no longer.
            </p>
          </section>

          <section>
            <h2 className={sectionHeading}>Your rights</h2>
            <p className="mt-2">
              You can ask us what we hold about you, ask us to correct it, ask us to erase it where no legal retention
              applies, withdraw a consent you gave, or complain about how we handled it. Email{' '}
              <a className={link} href={`mailto:${BUSINESS.email}`}>
                {BUSINESS.email}
              </a>{' '}
              or call{' '}
              <a className={link} href={`tel:${BUSINESS.phone}`}>
                {BUSINESS.phoneDisplay}
              </a>
              . Quote your booking reference (it starts with <span className="font-mono text-xs">EXB-</span>) so we can
              find the right record.
            </p>
          </section>

          <section>
            <h2 className={sectionHeading}>Chat messages</h2>
            <p className="mt-2">
              When you send a message, its text and the recent messages you sent in that browser session are sent to
              {' '}{BUSINESS.name}&apos;s server and then to OpenAI to generate a service response. We ask OpenAI not to
              retain the conversation. Do not enter passwords, device passcodes, OTPs, card or bank details, government
              IDs, or private documents.
            </p>
            <p className="mt-3">
              The assistant works out what is wrong with your device across several questions, so the conversation is
              kept: the messages themselves, plus what it concluded — the device, the fault, the urgency, and the price
              range it showed you. The workshop reads this so that if you call, you do not have to explain everything
              again.
            </p>
          </section>

          <section>
            <h2 className={sectionHeading}>Giving the assistant your number</h2>
            <p className="mt-2">
              The assistant will only save your name and mobile number if it asks whether the workshop may contact you
              about the repair and you say yes. Declining does not limit anything else it can help you with — you can get
              a diagnosis and a price range without leaving any contact details at all, and you can book a slot yourself
              from the booking page instead.
            </p>
            <p className="mt-3">
              If you do agree, the details become an enquiry the workshop follows up, handled exactly as described above.
              A conversation that never becomes a booking or an enquiry is stripped of your name and number and its
              transcript deleted after about three months.
            </p>
          </section>

          <section>
            <h2 className={sectionHeading}>Optional microphone input</h2>
            <p className="mt-2">
              The microphone button uses your browser&apos;s speech-recognition feature. Depending on your browser and
              settings, your browser vendor may process audio to turn it into text. We receive the resulting text only
              when you send it. Voice input is optional; you can always type.
            </p>
          </section>

          <section>
            <h2 className={sectionHeading}>What the assistant can access and do</h2>
            <p className="mt-2">
              The assistant receives reviewed service information, indicative price ranges, business contact details, and
              owner-approved public offers. It cannot access customer accounts, repair jobs, invoices, WhatsApp
              conversations, private photos, or payment records.
            </p>
            <p className="mt-3">
              It can look up genuine prices from our service list, check which appointment windows are actually free, and
              suggest one to you. It cannot book anything itself — a suggested slot appears as a card that you complete,
              so no appointment is ever made in your name without you doing it. It cannot take payment or create a repair
              job either.
            </p>
          </section>

          <section>
            <h2 className={sectionHeading}>Accuracy and human support</h2>
            <p className="mt-2">
              Chat guidance is informational, and a booking is a request rather than a confirmed appointment until we
              accept it. A technician confirms diagnosis, compatibility, stock, exact pricing, final turnaround and
              applicable warranty after inspection. For immediate human help, call{' '}
              <a className={link} href={`tel:${BUSINESS.phone}`}>
                {BUSINESS.phoneDisplay}
              </a>{' '}
              or use WhatsApp from the website.
            </p>
          </section>

          <section>
            <h2 className={sectionHeading}>Questions</h2>
            <p className="mt-2">
              Contact{' '}
              <a className={link} href={`mailto:${BUSINESS.email}`}>
                {BUSINESS.email}
              </a>{' '}
              for questions about this notice.
            </p>
          </section>
        </div>
      </article>
    </div>
  )
}
