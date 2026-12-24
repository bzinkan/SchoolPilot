import { PublicLink } from './PublicInquiryJourney';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Pause, Play } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useLicenses } from '../contexts/LicenseContext';
import {
  LARGE_SCHOOL_ONE_APP_PER_STUDENT, LARGE_SCHOOL_STUDENTS, MINIMUM_YEARLY_ORDER_DOLLARS,
  MONITORING_24_7_PER_STUDENT, perStudentRateDollars,
} from '../shared/utils/pricing';
import schoolScene from './school-day.svg';
import './schoolDay.css';
import OnboardingLink from './onboarding/OnboardingLink';

// Keep the extra marketing sections hidden. Pricing links directly to the inquiry.
const SHOW_MARKETING = false;

const PRODUCTS = [
  {
    id: 'classpilot', name: 'ClassPilot', color: '#f5b81e', time: '9:05 am', at: '09:05',
    question: 'Is that video part of the lesson?',
    example: 'Check a student’s open tabs and send a private message.',
    flight: {
      path: 'M-72 90 C42 32 62 126 148 78 S248 11 369 45 S565 65 767 23',
      duration: '21s', start: '-6.384s', scale: 0.88,
    },
  },
  {
    id: 'passpilot', name: 'PassPilot', color: '#3977dc', time: '11:18 am', at: '11:18',
    question: 'Who’s still out on a pass?',
    example: 'See where students are headed and how long they’ve been out.',
    flight: {
      path: 'M757 153 C618 79 527 30 423 56 S253 130 170 126 S55 179 -45 127',
      duration: '23s', start: '-5.842s', scale: 0.61, reverse: true,
    },
  },
  {
    id: 'gopilot', name: 'GoPilot', color: '#795bcf', time: '3:10 pm', at: '15:10',
    question: 'Car 42 is here. Who needs to know?',
    example: 'Let the teacher know, then confirm pickup at the curb.',
    flight: {
      path: 'M-55 145 C52 117 108 5 210 35 S350 52 463 40 S594 103 784 79',
      duration: '26s', start: '-13.312s', scale: 0.59,
    },
  },
];

const PRICE_ROWS = [
  { apps: 1, label: 'Any one app' },
  { apps: 2, label: 'Any two apps' },
  { apps: 3, label: 'All three apps' },
];

function Brand() {
  return (
    <PublicLink className="sd-brand" href="/" aria-label="SchoolPilot home">
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <rect width="44" height="44" rx="10" fill="#152f49" />
        <path d="M8 13 36 22 8 31 14 22Z" fill="white" />
        <path d="M14 22 36 22 8 31Z" fill="#ffcb31" />
      </svg>
      SchoolPilot
    </PublicLink>
  );
}

// The trail mask and the plane share a timeline, so pausing freezes both.
// Normalized path lengths keep the animation independent of viewport size.
function Flight({ product }) {
  const { id, color, flight } = product;
  const { path, scale, reverse } = flight;
  const timing = { dur: flight.duration, begin: flight.start, repeatCount: 'indefinite' };
  const length = 0.16 * scale;
  const bank = reverse ? -1 : 1;
  return (
    <g color={color}>
      <mask id={`sd-trail-${id}`} maskUnits="userSpaceOnUse" x="0" y="0" width="720" height="200">
        <path d={path} pathLength="1" fill="none" stroke="white" strokeWidth="6"
          strokeDasharray={`${length * 0.89} 2`}>
          <animate attributeName="stroke-dashoffset" from={length} to={length - 1} {...timing} />
        </path>
      </mask>
      <path d={path} fill="none" stroke="currentColor" strokeWidth="2.3"
        strokeDasharray="5 7" strokeLinecap="round" opacity=".87" mask={`url(#sd-trail-${id})`} />
      <g>
        <animateMotion path={path} rotate="auto" {...timing} />
        <use href="#sd-plane" transform={`rotate(${bank * 4}) scale(${scale} ${bank * scale})`} />
      </g>
    </g>
  );
}

function SchoolScene() {
  const scene = useRef(null);
  const [paused, setPaused] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setPaused(motion.matches);
    motion.addEventListener('change', update);
    return () => motion.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (paused) scene.current.pauseAnimations();
    else scene.current.unpauseAnimations();
  }, [paused]);

  const label = paused ? 'Play airplanes' : 'Pause airplanes';
  const Icon = paused ? Play : Pause;
  return (
    <>
      <svg ref={scene} className="sd-scene" viewBox="0 0 720 442" aria-hidden="true">
        <defs>
          <g id="sd-plane">
            <path fill="currentColor" d="M-35-21 42-8-14 6Z" />
            <path fill="currentColor" d="M-14 6 42-8-20 21Z" />
            <path fill="#143356" opacity=".32" d="M-14 6 42-8-20 21Z" />
            <path fill="currentColor" d="M-10 11 42-8-1 29Z" />
            <path fill="#fff" opacity=".26" d="M-10 11 42-8-1 29Z" />
            <path fill="#182c46" opacity=".65" d="M-10 11-20 21-8 16Z" />
            <path fill="none" stroke="white" strokeOpacity=".72" strokeWidth="1.25" d="M-14 6 41-8-10 11" />
          </g>
        </defs>
        <image href={schoolScene} width="720" height="442" />
        {PRODUCTS.map(product => <Flight key={product.id} product={product} />)}
      </svg>
      <button type="button" className="sd-motion" aria-label={label} title={label}
        onClick={() => setPaused(value => !value)}>
        <Icon size={16} aria-hidden="true" />
      </button>
    </>
  );
}

// Every figure comes from the file the invoice preview uses.
function Pricing() {
  const section = useRef(null);
  // One app stops at the price of a large school, so nobody pays more for having fewer students.
  const oneAppCap = LARGE_SCHOOL_STUDENTS * LARGE_SCHOOL_ONE_APP_PER_STUDENT;
  const capFrom = oneAppCap / perStudentRateDollars(1, 1);
  const largeSchool = LARGE_SCHOOL_STUDENTS.toLocaleString('en-US');

  // The page renders after the browser has already looked for the #pricing target.
  useEffect(() => {
    if (window.location.hash === '#pricing') section.current.scrollIntoView();
  }, []);

  return (
    <section ref={section} id="pricing" className="sd-sky" aria-labelledby="sd-pricing-title">
      <div className="sd-wrap sd-pricing">
        <div className="sd-pricing-intro">
          <h2 id="sd-pricing-title">Pricing</h2>
          <p>Prices are per student, per year. Every app costs the same, so choose the ones your school needs.</p>
        </div>
        <div>
          <table>
            <thead>
              <tr>
                <th scope="col">Apps</th>
                <th scope="col">Per student, per year</th>
              </tr>
            </thead>
            <tbody>
              {PRICE_ROWS.map(({ apps, label }) => (
                <tr key={apps}>
                  <th scope="row">
                    {label}
                    {apps === 1 && (
                      <small>
                        Schools with {capFrom} to {largeSchool} students pay a flat ${oneAppCap.toLocaleString('en-US')}.
                        Over {largeSchool} students, it’s ${LARGE_SCHOOL_ONE_APP_PER_STUDENT} each.
                      </small>
                    )}
                  </th>
                  <td>${perStudentRateDollars(apps, 1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul>
            <li>The smallest yearly order is ${MINIMUM_YEARLY_ORDER_DOLLARS}.</li>
            <li>After-hours monitoring is optional and adds ${MONITORING_24_7_PER_STUDENT} per student.</li>
          </ul>
          <p>
            Want a quote for your school? <PublicLink href="/get-started">Request information</PublicLink> or email{' '}
            <a href="mailto:hello@school-pilot.net?subject=SchoolPilot%20pricing">hello@school-pilot.net</a>.
          </p>
        </div>
      </div>
    </section>
  );
}

export default function SchoolpilotLanding() {
  const { user } = useAuth();
  const { roleBasedDefaultPath } = useLicenses();
  const dashboardPath = user?.isSuperAdmin === true ? '/super-admin/schools' : (roleBasedDefaultPath || '/classpilot');

  return (
    <div className="school-day-home">
      <header className="sd-sky">
        <div className="sd-wrap sd-head">
          <Brand />
          <nav aria-label="Main">
            {PRODUCTS.map(({ id, name }) => <PublicLink key={id} href={`/products/${id}`}>{name}</PublicLink>)}
            <a href="#pricing">Pricing</a>
            <OnboardingLink>School setup</OnboardingLink>
          </nav>
          <a className="sd-solid" href={user ? dashboardPath : '/login'}>
            {user ? 'Go to Dashboard' : 'Sign in'}
          </a>
        </div>
      </header>
      <main>
        <section className="sd-sky" aria-labelledby="sd-title">
          <div className="sd-wrap sd-hero">
            <div className="sd-intro">
              <h1 id="sd-title">School management tools that work together</h1>
              <p>See what’s open on student Chromebooks, who’s out on a hall pass and whose ride just pulled up.</p>
              {SHOW_MARKETING && <p>Classroom monitoring, digital hall passes, and dismissal management for K–12 schools.</p>}
            </div>
            <SchoolScene />
          </div>
        </section>
        <section id="products" className="sd-wrap sd-moments" aria-label="A day with SchoolPilot">
          {SHOW_MARKETING && <h2>Our Products</h2>}
          {PRODUCTS.map(({ id, color, name, at, time, question, example }) => (
            <PublicLink key={id} href={`/products/${id}`} className="sd-moment">
              <time dateTime={at}>{time}</time>
              <h2>
                <svg viewBox="-39 -25 86 58" color={color} aria-hidden="true"><use href="#sd-plane" /></svg>
                {name}
              </h2>
              <div className="sd-blurb">
                <strong>{question}</strong>
                <p>{example}</p>
              </div>
              <span className="sd-next"><ArrowRight size={20} aria-hidden="true" /></span>
            </PublicLink>
          ))}
        </section>
        <Pricing />
        {SHOW_MARKETING && (
          <section className="sd-campaign">
            <h2>Three tools. One dashboard. Better together, but great on their own.</h2>
            <p>Tell us what your school needs and we’ll follow up with onboarding, IT, and billing details.</p>
            <PublicLink className="sd-solid" href="/get-started">Request Information</PublicLink>
          </section>
        )}
      </main>
      <footer className="sd-wrap sd-footer">
        <Brand />
        <nav aria-label="SchoolPilot resources">
          {PRODUCTS.map(({ id, name }) => <PublicLink key={id} href={`/products/${id}`}>{name}</PublicLink>)}
          <a href="/privacy">Privacy</a>
          <a href="/security">Security</a>
          <a href="/terms">Terms</a>
        </nav>
        <a href="mailto:hello@school-pilot.net">hello@school-pilot.net</a>
        <small>© {new Date().getFullYear()} SchoolPilot. All rights reserved.</small>
      </footer>
    </div>
  );
}
