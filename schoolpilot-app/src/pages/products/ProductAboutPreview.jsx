import { Maximize2 } from 'lucide-react';
import './productAboutPreview.css';

const previews = {
  classpilot: {
    name: 'ClassPilot',
    description: 'ClassPilot teacher dashboard showing Chromebook screenshots and class tools.',
  },
  'classpilot-roster': {
    name: 'ClassPilot student grid',
    description: 'ClassPilot screen previews for the students in an Earth Science class.',
  },
  passpilot: {
    name: 'PassPilot',
    description: 'PassPilot class dashboard showing active hall passes, elapsed time and an overdue pass.',
  },
  gopilot: {
    name: 'GoPilot',
    description: 'GoPilot dismissal dashboard with the car line, student pickup status and arrival controls.',
  },
};

// Captured from the web app with fictional records. Public pages never
// mount the signed-in dashboards or request student data.
export default function ProductAboutPreview({ product }) {
  const { name, description } = previews[product];
  const src = `/previews/${product}.webp`;
  return (
    <figure className="product-screenshot">
      <a href={src} target="_blank" rel="noopener noreferrer"
        aria-label={`View ${name} at full size in a new tab`}>
        <img src={src} width="1440" height="960" alt={description}
          loading={product === 'classpilot-roster' ? 'lazy' : 'eager'} />
        <span><Maximize2 size={14} aria-hidden="true" /> View full size</span>
      </a>
      <figcaption>Fictional student data</figcaption>
    </figure>
  );
}
