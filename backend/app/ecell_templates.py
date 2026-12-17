"""Official Portfolio-Wise Generalized Outreach Templates for Entrepreneurship Cell, IIT Kharagpur.

Organized strictly into the 3 operational E-Cell IIT Kharagpur portfolios:
  1. CnA (Competitions & Associations)
  2. SnA (Startups & Alumni Relations)
  3. Events

Design Guarantees:
- Zero hardcoded personal member names or dates/years/edition numbers: every mailer is
  100% evergreen and generalized so any portfolio member can launch directly without
  providing extra context.
- Blank-cell-safe fallback filters (`{{ name | default(...) }}`) on every variable so
  campaigns render cleanly even when a sheet contains only recipient email addresses.
- Subtle Spintax variations (`{option A|option B}`) to maintain distinct message hashes
  under bulk-mail classifiers while preserving formal institutional tone.
- Self-contained multi-step follow-up sequences (`follow_ups`) embedded directly inside
  each template so loading a template pre-configures the entire outreach campaign.
"""
from __future__ import annotations

from typing import Any

PORTFOLIO_CNA = "CnA (Competitions & Associations)"
PORTFOLIO_SNA = "SnA (Startups & Alumni Relations)"
PORTFOLIO_EVENTS = "Events"

OFFICIAL_PORTFOLIOS: list[str] = [
    PORTFOLIO_CNA,
    PORTFOLIO_SNA,
    PORTFOLIO_EVENTS,
]


def _ges_follow_ups_compact(track_phrase: str) -> list[dict[str, Any]]:
    """Generalized multi-step follow-up sequence for GES Guest Speaker invitations."""
    return [
        {
            "delay_days": 3,
            "condition": "no_reply",
            "subject_template": "Gentle Reminder: Invitation to Speak at Global Entrepreneurship Summit – IIT Kharagpur",
            "body_template": f"""<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{{{ name | default("Sir/Ma'am") }}}},</p>

  <p>{{Greetings|Warm greetings}} from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>I hope you are doing well. We are writing to kindly follow up on our previous email regarding our invitation for you to join us as a <strong>Guest Speaker</strong> for the <strong>{track_phrase}</strong> sessions at the <strong>Global Entrepreneurship Summit (GES)</strong>, hosted by IIT Kharagpur.</p>

  <p>We would be truly honored to host you at IIT Kharagpur, and we believe your presence would add immense value to the summit while inspiring thousands of students, innovators, and entrepreneurs in attendance.</p>

  <p>Over past editions, GES has been graced by distinguished personalities such as <strong>Mr. Sundar Pichai</strong> (CEO, Alphabet), <strong>Hon&rsquo;ble Minister Smriti Irani</strong>, <strong>Hon&rsquo;ble Minister Nitin Gadkari</strong>, <strong>Dr. Kiran Mazumdar Shaw</strong> (Chairperson, Biocon), <strong>Mr. Raja Rajamannar</strong> (CMO, Mastercard), <strong>Mrs. Sujata Kolekar</strong> (MD, Accenture Japan), <strong>Mr. Rahul Jaimini</strong> (Co-founder, Swiggy), and <strong>Mr. Amitabh Chaudhary</strong> (CEO, Axis Bank), among many others. Their insights have greatly enriched the summit, and we would be delighted to welcome you to this esteemed cohort of thought leaders.</p>

  <p>As we are in the process of finalizing our speaker lineup, we would be grateful if you could share your availability at your earliest convenience. We would be glad to accommodate any preferences you may have regarding session format, scheduling, or specific topics you would like to address.</p>

  <p>Thank you once again for considering our invitation. Looking forward to hearing from you.</p>

  <p>Warm regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
        },
        {
            "delay_days": 4,
            "condition": "no_reply",
            "subject_template": "Follow-Up: Invitation to Speak at Global Entrepreneurship Summit – IIT Kharagpur",
            "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Sir/Ma'am") }},</p>

  <p>{Greetings|Warm greetings} from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>I hope your week is going well. We are writing to gently check in regarding our invitation to host you as a <strong>Guest Speaker</strong> at the <strong>Global Entrepreneurship Summit (GES)</strong> at IIT Kharagpur.</p>

  <p>GES has previously hosted some of the most influential figures in business, technology, and governance, including Mr. Sundar Pichai, Hon&rsquo;ble Minister Smriti Irani, Hon&rsquo;ble Minister Nitin Gadkari, Dr. Kiran Mazumdar Shaw, Mr. Raja Rajamannar, Mrs. Sujata Kolekar, Mr. Rahul Jaimini, and Mr. Amitabh Chaudhary, among others. We would be honored to feature your perspective among such distinguished speakers.</p>

  <p>If you require any additional details or would prefer a brief coordination call, our team would be glad to arrange one at your convenience.</p>

  <p>Looking forward to hearing from you.</p>

  <p>Warm regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
        },
        {
            "delay_days": 5,
            "condition": "no_reply",
            "subject_template": "Request for Update: Speaking Invitation for Global Entrepreneurship Summit – IIT Kharagpur",
            "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Sir/Ma'am") }},</p>

  <p>Greetings from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>I hope this message finds you well. This is a polite reminder regarding our invitation for you to speak at the <strong>Global Entrepreneurship Summit (GES)</strong>.</p>

  <p>Past editions of GES have consistently featured celebrated leaders such as Mr. Sundar Pichai, Hon&rsquo;ble Minister Nitin Gadkari, Dr. Kiran Mazumdar Shaw, Mr. Raja Rajamannar, Mrs. Sujata Kolekar, and Mr. Rahul Jaimini, whose insights added immense value to the summit. Your presence would greatly enrich this legacy.</p>

  <p>We remain completely flexible regarding session format, timing, or any specific requirements you may have, and a brief update on your availability would be truly appreciated as we finalize our agenda.</p>

  <p>Warm regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
        },
        {
            "delay_days": 6,
            "condition": "no_reply",
            "subject_template": "Final Follow-Up: Invitation to Speak at Global Entrepreneurship Summit – IIT Kharagpur",
            "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Sir/Ma'am") }},</p>

  <p>Greetings from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>I hope you are doing well. This is a final gentle reminder regarding our invitation for you to join us as a <strong>Guest Speaker</strong> at the <strong>Global Entrepreneurship Summit (GES)</strong> at IIT Kharagpur.</p>

  <p>With past speakers including Mr. Sundar Pichai, Hon&rsquo;ble Minister Smriti Irani, Hon&rsquo;ble Minister Nitin Gadkari, Dr. Kiran Mazumdar Shaw, Mr. Raja Rajamannar, Mrs. Sujata Kolekar, Mr. Rahul Jaimini, and Mr. Amitabh Chaudhary, we would be honored to include you as part of this distinguished lineup.</p>

  <p>We completely understand that your schedule may be demanding, and even a brief confirmation or update whenever convenient will help our team plan accordingly.</p>

  <p>Warm regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
        },
    ]


def _ges_initial_body(track_heading: str, domain_paragraph: str) -> str:
    """Generalized GES Guest Speaker invitation body tailored to a specific summit track."""
    return f"""<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{{{ name | default("Sir/Ma'am") }}}},</p>

  <p>Greetings from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>I hope this email finds you in great spirits. On behalf of the <strong>Entrepreneurship Cell, IIT Kharagpur</strong>, we are honored to extend a formal invitation for you to join us as a distinguished <strong>Guest Speaker ({track_heading})</strong> at the <strong>Global Entrepreneurship Summit (GES)</strong>, one of the most prestigious student-run entrepreneurship summits in the country.</p>

  <p>E-Cell, IIT Kharagpur is a non-profit student-run organization dedicated to fostering the spirit of entrepreneurship among students across India. Through flagship summits, workshops, and venture-building initiatives, we nurture the entrepreneurial mindset both on campus and nationwide. Our flagship conclave, the <strong>Global Entrepreneurship Summit (GES)</strong>, brings together visionary entrepreneurs, industry leaders, investors, and students under one roof on the IIT Kharagpur campus.</p>

  <p>The previous edition of GES witnessed an overwhelming response, with over <strong>2,700+ participants</strong> from across the country and insights shared by <strong>60+ luminaries</strong> from diverse industries. Over the editions, GES has had the privilege of hosting some of the most illustrious figures in business, technology, and governance, including:</p>
  <ul style="padding-left: 20px; margin: 10px 0;">
    <li><strong>Mr. Sundar Pichai</strong> &mdash; CEO, Alphabet</li>
    <li><strong>Hon&rsquo;ble Minister Smriti Irani</strong> &mdash; Former Union Minister, Government of India</li>
    <li><strong>Hon&rsquo;ble Minister Nitin Gadkari</strong> &mdash; Union Minister for Road Transport &amp; Highways, India</li>
    <li><strong>Dr. Kiran Mazumdar Shaw</strong> &mdash; Chairperson, Biocon</li>
    <li><strong>Mr. Raja Rajamannar</strong> &mdash; Chief Marketing Officer, Mastercard</li>
    <li><strong>Mrs. Sujata Kolekar</strong> &mdash; Managing Director, Accenture Japan</li>
    <li><strong>Mr. Rahul Jaimini</strong> &mdash; Co-founder, Swiggy</li>
    <li><strong>Mr. Amitabh Chaudhary</strong> &mdash; MD &amp; CEO, Axis Bank</li>
  </ul>

  <p>In addition to keynote addresses and fireside sessions, the summit features interactive workshops and conclaves in collaboration with leading organizations such as <strong>IBM, Rakuten, HDFC, and Startup India</strong>.</p>

  <p>{domain_paragraph}</p>

  <p>We are enthusiastic about hosting the upcoming edition in offline mode on the IIT Kharagpur campus, promising an inspiring convergence of leadership and entrepreneurial energy. Should your schedule require flexibility, we would be happy to coordinate session formats and logistics around your convenience.</p>

  <p>Looking forward to your positive response!</p>

  <p>Warm regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>"""


ECELL_TEMPLATES: list[dict[str, Any]] = [
    # =========================================================================
    # 1. CnA (Competitions & Associations)
    # =========================================================================
    {
        "name": "CnA: Empresario — Associating Partner Invitation",
        "category": PORTFOLIO_CNA,
        "format": "html",
        "file_path": "",
        "subject_template": "[E-Cell, IIT Kharagpur]: Association with your firm for Empresario",
        "body": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Investor") }},</p>

  <p>Greetings from the Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>I hope this email finds you well. We are reaching out from the <strong>Entrepreneurship Cell, IIT Kharagpur</strong> to invite your firm to associate with us for <strong>Empresario</strong>, our flagship <strong>Global Business Model Competition</strong>, which offers promising startups structured mentorship and a premier platform to pitch directly to venture capitalists, angel investors, and industry leaders.</p>

  <p><strong>Highlights from our previous edition:</strong></p>
  <ul style="padding-left: 20px; margin: 10px 0;">
    <li><strong>INR 1.2 Cr</strong> total prize pool, plus <strong>USD 8 Mn+</strong> in startup services and ecosystem incentives</li>
    <li><strong>3,500+</strong> Startup Registrations across diverse stages and sectors</li>
    <li><strong>5 dedicated tracks</strong> &mdash; Product &amp; Services, Social, IIT KGP, AI, and a Customized Track built around a partner&rsquo;s investment thesis</li>
    <li><strong>80+ VC associations</strong>, including Antler, Accel, WestBridge Capital, Tata Capital, ICICI Securities, and Paytm Money</li>
    <li><strong>Notable alumni ventures:</strong> Garuda Aerospace (USD 33.4 Mn raised), Heltar, Infinity Box, BluPower, Brown Living, Citispotter, Aker Foods, and F5 (USD 1.89 Mn raised)</li>
  </ul>

  <p><strong>As an Associating Partner, your firm receives:</strong></p>
  <ul style="padding-left: 20px; margin: 10px 0;">
    <li>Nationwide publicity and positioning as our official <strong>Associating Partner</strong></li>
    <li>Hyperlinked firm logo on the official Empresario website for one year</li>
    <li>Curated access to our ecosystem database of <strong>20,000+</strong> participants, speakers, startups, and alumni</li>
    <li>On-ground offline branding through video advertisements, banners, and standees across flagship events</li>
    <li>Dedicated partner mentions in publicity campaigns released across our official social media handles</li>
    <li>Media visibility via <strong>15+ national media bodies</strong> with a cumulative reach of <strong>25 Mn+</strong></li>
  </ul>

  <p>We would be pleased to share our detailed partnership proposal and customize deliverables aligned with your firm&rsquo;s thesis. Should you wish to discuss this over a brief meeting, we would be glad to arrange one at your convenience; alternatively, please feel free to reply directly to this email with any queries.</p>

  <p>Warm regards,<br/>
  <strong>Competitions &amp; Associations (CnA)</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
        "follow_ups": [
            {
                "delay_days": 3,
                "condition": "no_reply",
                "subject_template": "Re: [E-Cell, IIT Kharagpur]: Association with your firm for Empresario",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Investor") }},</p>

  <p>{Greetings|Warm greetings} from the Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>I hope you are doing well. We are writing to follow up on our previous email inviting your firm to onboard as an <strong>Associating Partner</strong> for <strong>Empresario</strong>, our Global Business Model Competition.</p>

  <p>With <strong>3,500+ startup registrations</strong> across Product &amp; Services, Social, IIT KGP, AI, and partner-customized tracks alongside 80+ VC associations, Empresario provides high-signal deal flow, jury evaluation access, and nationwide brand visibility reaching 25 Mn+.</p>

  <p>We would be glad to schedule a short 15-minute call to walk through the evaluation structure and partnership deliverables at your convenience. Looking forward to your response.</p>

  <p>Warm regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
            },
            {
                "delay_days": 5,
                "condition": "no_reply",
                "subject_template": "Final Follow-Up: Empresario Association – E-Cell, IIT Kharagpur",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Investor") }},</p>

  <p>Greetings from the Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>We wanted to check in once more regarding a potential association with your firm for <strong>Empresario</strong>. As we are currently finalizing our associating partner cohort and track allocations, even a brief reply or redirection to the relevant team member at your firm would help us coordinate seamlessly.</p>

  <p>Thank you for your time and consideration.</p>

  <p>Warm regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
            },
        ],
    },
    {
        "name": "CnA: Startup Services Program (SSP) — Service Partner Collaboration",
        "category": PORTFOLIO_CNA,
        "format": "html",
        "file_path": "",
        "subject_template": "[E-Cell, IIT Kharagpur]: Partnership with your firm for Startup Services Program",
        "body": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Sir/Ma'am") }},</p>

  <p>Greetings from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>We are reaching out from the <strong>Entrepreneurship Cell, IIT Kharagpur</strong>. E-Cell is a non-profit student organization aimed at fostering the spirit of entrepreneurship among college students across India. Throughout the academic cycle, we spearhead flagship initiatives to promote innovation and support students and alumni in building scalable enterprises.</p>

  <p>The <strong>Startup Services Program (SSP)</strong> is a dedicated ecosystem initiative by E-Cell, IIT Kharagpur that empowers fledgling startups with essential operational services &mdash; spanning cloud &amp; technology infrastructure, software tools, legal &amp; compliance advisory, financial services, and co-working spaces. By offering services at complimentary or discounted tiers, this initiative eases early financial hurdles and accelerates student and alumni ventures from IIT Kharagpur. Partnering with us enables your platform and expertise to become a catalyst in their growth journey!</p>

  <p>We invite your company to collaborate with our <strong>Startup Services Program</strong>. Below are the deliverables we extend for your consideration:</p>

  <p><strong>Deliverables from Entrepreneurship Cell, IIT Kharagpur:</strong></p>
  <ul style="padding-left: 20px; margin: 10px 0;">
    <li>Your firm will be branded as an official <strong>&ldquo;Service Partner&rdquo;</strong> of Entrepreneurship Cell, IIT Kharagpur across spotlight initiatives including <strong>Empresario</strong> and the <strong>Global Entrepreneurship Summit</strong>, which garnered an audience of <strong>4,000+</strong> from across the country and participation from <strong>1,750+ startups</strong> in the previous edition.</li>
    <li>Opportunity to conduct a dedicated workshop during the <strong>Global Entrepreneurship Summit</strong>, attended by <strong>2,000+ participants</strong> nationwide and <strong>270+ startups</strong> in the previous edition.</li>
    <li>Featured mention of your company as our <strong>&ldquo;Service Partner&rdquo;</strong> in official mailers dispatched to our database of thousands of startups, entrepreneurs, VCs, and alumni.</li>
    <li>Hyperlinked logo of your company on E-Cell&rsquo;s official website for one year.</li>
    <li>Special mention as <strong>&ldquo;Service Partner&rdquo;</strong> across all official social media handles of E-Cell, IIT Kharagpur with a cumulative reach of <strong>100,000+</strong>.</li>
    <li>Dedicated listing of services, credits, and discounted tiers provided by your company on E-Cell, IIT Kharagpur&rsquo;s <strong>Startup Services Program Portal</strong>.</li>
  </ul>

  <p>We would be delighted to arrange a brief meeting for further discussion. If you have any queries or require additional information, please feel free to reach out by replying to this email.</p>

  <p style="font-size: 13px; color: #475569;"><em>Note: The choice to avail listed services remains at the discretion of each participating startup or team.</em></p>

  <p>We eagerly anticipate your response and a productive collaboration!</p>

  <p>Thanks and Regards,<br/>
  <strong>Competitions &amp; Associations (CnA)</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
        "follow_ups": [
            {
                "delay_days": 3,
                "condition": "no_reply",
                "subject_template": "Re: [E-Cell, IIT Kharagpur]: Partnership with your firm for Startup Services Program",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Sir/Ma'am") }},</p>

  <p>{Greetings|Warm greetings} from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>I hope you are doing well. We are following up on our invitation to onboard your organization as an official <strong>Service Partner</strong> under E-Cell IIT Kharagpur&rsquo;s <strong>Startup Services Program (SSP)</strong>.</p>

  <p>Collaborating with SSP places your offerings directly in front of <strong>1,750+ early-stage startups</strong> across Empresario and the Global Entrepreneurship Summit, alongside year-round visibility on our official portal and social channels (100,000+ reach).</p>

  <p>Please let us know a convenient slot for a quick 15-minute call to align on credit tiers or partner benefits. Looking forward to hearing from you!</p>

  <p>Thanks and Regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
            },
            {
                "delay_days": 5,
                "condition": "no_reply",
                "subject_template": "Final Check-In: Startup Services Program Partnership – E-Cell, IIT Kharagpur",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Sir/Ma'am") }},</p>

  <p>Greetings from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>We wanted to follow up one final time regarding our invitation to collaborate as a <strong>Service Partner</strong> for our Startup Services Program. As we are updating our partner directory for our incoming cohort of campus and Empresario startups, even a quick confirmation on whether this aligns with your partnerships roadmap would be very helpful.</p>

  <p>Thanks and Regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
            },
        ],
    },
    {
        "name": "CnA: Entrepreneurship Awareness Drive (EAD) & Ecosystem Association",
        "category": PORTFOLIO_CNA,
        "format": "html",
        "file_path": "",
        "subject_template": "[E-Cell, IIT Kharagpur]: Strategic Ecosystem Association for Entrepreneurship Awareness Drive",
        "body": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Partner") }},</p>

  <p>Greetings from the Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>I hope this email finds you well. We are writing from the <strong>Entrepreneurship Cell, IIT Kharagpur</strong> to explore a strategic ecosystem association with your organization for our nationwide outreach initiative, the <strong>Entrepreneurship Awareness Drive (EAD)</strong>, and allied startup competitions.</p>

  <p>Conducted across <strong>20+ major cities</strong> across India, EAD is one of the largest grassroots entrepreneurship drives in the country, engaging <strong>30,000+ collegiate students, early-stage founders, incubators, and ecosystem leaders</strong> through regional conclaves, keynote sessions, workshops, and pitch auditions feeding directly into Empresario and the Global Entrepreneurship Summit.</p>

  <p><strong>Key Deliverables of an Ecosystem Association:</strong></p>
  <ul style="padding-left: 20px; margin: 10px 0;">
    <li>Official positioning as an <strong>Ecosystem / Outreach Partner</strong> across pan-India regional chapters and digital campaigns</li>
    <li>Hyperlinked logo presence on official E-Cell IIT Kharagpur portals and partner mailers</li>
    <li>Co-branded knowledge sessions, regional jury/mentorship slots, and community cross-promotion</li>
    <li>Direct outreach visibility across our network of <strong>20,000+ founders, student innovators, VCs, and alumni</strong></li>
    <li>Amplification across E-Cell social media channels (100,000+ community reach) and national media partners</li>
  </ul>

  <p>We would be delighted to tailor a mutually impactful collaboration framework with your team. Please let us know if we could schedule a brief call at your convenience, or feel free to reply to this email for our association deck.</p>

  <p>Warm regards,<br/>
  <strong>Competitions &amp; Associations (CnA)</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
        "follow_ups": [
            {
                "delay_days": 3,
                "condition": "no_reply",
                "subject_template": "Re: [E-Cell, IIT Kharagpur]: Strategic Ecosystem Association for Entrepreneurship Awareness Drive",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Partner") }},</p>

  <p>Greetings from the Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>We are writing to follow up on our proposal for an ecosystem association across our pan-India <strong>Entrepreneurship Awareness Drive (EAD)</strong> and flagship competitions. We would love to explore co-branded visibility, speaker/workshop synergies, and community amplification with your team.</p>

  <p>Would you be open to a quick 15-minute discussion at your convenience?</p>

  <p>Warm regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
            },
            {
                "delay_days": 5,
                "condition": "no_reply",
                "subject_template": "Final Follow-Up: Ecosystem Association with E-Cell, IIT Kharagpur",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Partner") }},</p>

  <p>Greetings from the Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>Checking in once more as we finalize our regional and national association roster. Please let us know if your team would like to explore an outreach or ecosystem partnership with E-Cell, IIT Kharagpur &mdash; a brief note either way helps us coordinate our deliverables.</p>

  <p>Warm regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
            },
        ],
    },
    {
        "name": "CnA: Media & Outreach Partner Association — Flagship Initiatives",
        "category": PORTFOLIO_CNA,
        "format": "html",
        "file_path": "",
        "subject_template": "[E-Cell, IIT Kharagpur]: Media & Outreach Association for Flagship Initiatives",
        "body": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Sir/Ma'am") }},</p>

  <p>Greetings from the Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>We are reaching out from the <strong>Competitions &amp; Associations</strong> team at <strong>Entrepreneurship Cell, IIT Kharagpur</strong> to invite your publication and platform to collaborate with us as an official <strong>Media &amp; Outreach Partner</strong> across our flagship initiatives &mdash; the <strong>Global Entrepreneurship Summit (GES)</strong> and <strong>Empresario</strong>.</p>

  <p>Our flagship platforms convene <strong>3,500+ startups, 80+ venture capital firms, 60+ global industry speakers, and thousands of delegates</strong> across India, generating high-value entrepreneurial stories, founder interviews, and technology leadership conversations.</p>

  <p><strong>Deliverables we offer our Media &amp; Outreach Partners:</strong></p>
  <ul style="padding-left: 20px; margin: 10px 0;">
    <li>Official branding as <strong>Media Partner</strong> on our websites, social media campaigns (100,000+ reach), and campus event backdrops/standees</li>
    <li>Priority press passes and exclusive interview access to keynote speakers, VCs, and winning startup founders</li>
    <li>Logo placement across nationwide outreach mailers sent to 20,000+ founders, investors, alumni, and students</li>
  </ul>

  <p>We would be glad to share our media partnership deliverables sheet and align on coverage milestones over a brief call. Looking forward to collaborating with your team!</p>

  <p>Warm regards,<br/>
  <strong>Competitions &amp; Associations (CnA)</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
        "follow_ups": [
            {
                "delay_days": 3,
                "condition": "no_reply",
                "subject_template": "Re: [E-Cell, IIT Kharagpur]: Media & Outreach Association for Flagship Initiatives",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Sir/Ma'am") }},</p>

  <p>Greetings from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>Following up kindly on our invitation for a <strong>Media &amp; Outreach Partnership</strong> covering our flagship summit and startup competitions. Please let us know if we can share our media deliverables proposal or connect briefly over a call.</p>

  <p>Warm regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
            },
        ],
    },

    # =========================================================================
    # 2. SnA (Startups & Alumni Relations)
    # =========================================================================
    {
        "name": "SnA: KGP Entrepreneurs Meet (KEM) — Alumni Founder & Investor Invitation",
        "category": PORTFOLIO_SNA,
        "format": "html",
        "file_path": "",
        "subject_template": "[E-Cell, IIT Kharagpur]: Invitation to KGP Entrepreneurs Meet (KEM) — Alumni Conclave",
        "body": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Alumnus/Alumna") }},</p>

  <p>Warm greetings from your alma mater and the <strong>Entrepreneurship Cell, IIT Kharagpur</strong>!</p>

  <p>I hope this email finds you in great spirits. We are reaching out from the <strong>Startups &amp; Alumni Relations (SnA)</strong> portfolio at Entrepreneurship Cell, IIT Kharagpur to extend a cordial invitation to you for the <strong>KGP Entrepreneurs Meet (KEM)</strong>, our dedicated conclave uniting IIT Kharagpur&rsquo;s distinguished community of alumni founders, venture investors, and industry builders.</p>

  <p>IIT Kharagpur alumni have built some of the most impactful technology companies, deep-tech ventures, and investment funds globally. <strong>KGP Entrepreneurs Meet (KEM)</strong> is curated to strengthen bonds across generations of KGPian entrepreneurs while creating direct mentorship, investment, and co-building bridges with emerging student and alumni startups from the institute.</p>

  <p><strong>Key Highlights of KGP Entrepreneurs Meet (KEM):</strong></p>
  <ul style="padding-left: 20px; margin: 10px 0;">
    <li><strong>Closed-Door Alumni Founder &amp; Investor Roundtables:</strong> Candid peer discussions on scaling, fundraising, deep-tech commercialization, and global expansion</li>
    <li><strong>Campus Startup Showcase:</strong> Curated interactions with high-potential IIT Kharagpur student and early-stage alumni ventures</li>
    <li><strong>Ecosystem Networking Mixer:</strong> High-trust networking among KGPian founders, CXOs, angel investors, and venture partners</li>
  </ul>

  <p>Your entrepreneurial journey is a strong inspiration to aspiring builders on campus, and we would be deeply honored by your presence. We kindly request you to share your interest and availability so our team can coordinate all arrangements seamlessly around your schedule.</p>

  <p>Looking forward to welcoming you and hearing from you soon!</p>

  <p>Warm regards,<br/>
  <strong>Startups &amp; Alumni Relations (SnA)</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
        "follow_ups": [
            {
                "delay_days": 3,
                "condition": "no_reply",
                "subject_template": "Gentle Reminder: Invitation to KGP Entrepreneurs Meet (KEM) – E-Cell, IIT Kharagpur",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Alumnus/Alumna") }},</p>

  <p>Warm greetings from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>I hope you are doing well. We are writing to gently follow up on our invitation to host you at the <strong>KGP Entrepreneurs Meet (KEM)</strong> alongside fellow IIT Kharagpur alumni founders, operators, and investors.</p>

  <p>It would be a privilege to have your perspective in our alumni roundtables and founder showcase. Please let us know if you would be open to joining us, and our team will gladly share complete schedule details and coordinate logistics at your convenience.</p>

  <p>Warm regards,<br/>
  <strong>Startups &amp; Alumni Relations (SnA)</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
            },
            {
                "delay_days": 5,
                "condition": "no_reply",
                "subject_template": "Final Follow-Up: KGP Entrepreneurs Meet (KEM) Alumni Invitation – IIT Kharagpur",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Alumnus/Alumna") }},</p>

  <p>Greetings from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>We wanted to check in once more regarding our invitation to the <strong>KGP Entrepreneurs Meet (KEM)</strong>. We completely understand how demanding your schedule may be &mdash; even a brief note on your availability or interest in future alumni chapters and campus startup interactions would be deeply appreciated.</p>

  <p>Warm regards,<br/>
  <strong>Startups &amp; Alumni Relations (SnA)</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
            },
        ],
    },
    {
        "name": "SnA: Alumni Approach — Flagship Events & Speaker / Panel Invitation",
        "category": PORTFOLIO_SNA,
        "format": "html",
        "file_path": "",
        "subject_template": "[E-Cell, IIT Kharagpur]: Inviting You Back to IIT Kharagpur for Our Flagship Entrepreneurship Events",
        "body": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Alumnus/Alumna") }},</p>

  <p>Warm greetings from the <strong>Entrepreneurship Cell, IIT Kharagpur</strong>!</p>

  <p>I hope this email finds you well. Reaching out from the <strong>Startups &amp; Alumni Relations</strong> team at E-Cell, IIT Kharagpur, we are delighted to invite you back to your alma mater as a distinguished <strong>Alumni Speaker &amp; Guest of Honor</strong> for our upcoming flagship entrepreneurship initiatives, including the <strong>Global Entrepreneurship Summit (GES)</strong> and alumni leadership forums.</p>

  <p>For current students at IIT Kharagpur, hearing directly from an alumnus who walked the same corridors and went on to build impactful ventures and leadership careers carries unmatched resonance. Our flagship summit brings together <strong>2,700+ delegates, 270+ startups, and leading investors</strong> from across the nation.</p>

  <p><strong>Ways You Can Engage During Your Visit / Session:</strong></p>
  <ul style="padding-left: 20px; margin: 10px 0;">
    <li><strong>Fireside Chat or Panel Discussion:</strong> Sharing candid lessons from your career, leadership transitions, and industry outlook</li>
    <li><strong>1-on-1 Campus Founder Clinics:</strong> Advising shortlisted IIT Kharagpur student startups building across AI, deep-tech, SaaS, and sustainability</li>
    <li><strong>Alumni-Student Interactive Mixer:</strong> Inspiring aspiring student entrepreneurs on campus</li>
  </ul>

  <p>Our team will take complete care of travel, hospitality, and session scheduling tailored to your preferences (with flexible online options should travel not be feasible). We would be grateful if you could share your interest and convenient availability.</p>

  <p>Looking forward to welcoming you back to IIT Kharagpur!</p>

  <p>Warm regards,<br/>
  <strong>Startups &amp; Alumni Relations (SnA)</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
        "follow_ups": [
            {
                "delay_days": 4,
                "condition": "no_reply",
                "subject_template": "Re: [E-Cell, IIT Kharagpur]: Inviting You Back to IIT Kharagpur for Our Flagship Entrepreneurship Events",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Alumnus/Alumna") }},</p>

  <p>Warm greetings from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>We are writing to kindly follow up on our invitation to host you as a distinguished <strong>Alumni Speaker / Panelist</strong> for our flagship entrepreneurship initiatives at IIT Kharagpur. We remain flexible across in-person campus sessions or virtual formats based on your calendar.</p>

  <p>We would be honored to hear from you whenever convenient.</p>

  <p>Warm regards,<br/>
  <strong>Startups &amp; Alumni Relations (SnA)</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
            },
            {
                "delay_days": 5,
                "condition": "no_reply",
                "subject_template": "Final Reminder: Alumni Speaker Invitation – E-Cell, IIT Kharagpur",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Alumnus/Alumna") }},</p>

  <p>Greetings from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>Checking in one last time regarding our invitation to feature you in our upcoming alumni leadership and entrepreneurship sessions. Even a short update on your availability helps our team plan the lineup smoothly. Thank you for your continued support of the IIT Kharagpur ecosystem!</p>

  <p>Warm regards,<br/>
  <strong>Startups &amp; Alumni Relations (SnA)</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
            },
        ],
    },
    {
        "name": "SnA: Alumni Approach — Campus Startup Mentorship & Advisory Cohort",
        "category": PORTFOLIO_SNA,
        "format": "html",
        "file_path": "",
        "subject_template": "[E-Cell, IIT Kharagpur]: Invitation to Mentor IIT Kharagpur Student & Early-Stage Startups",
        "body": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Alumnus/Alumna") }},</p>

  <p>Greetings from the <strong>Entrepreneurship Cell, IIT Kharagpur</strong>!</p>

  <p>We hope you are doing well. Through our <strong>Startups &amp; Alumni Relations (SnA)</strong> initiative, E-Cell IIT Kharagpur actively connects promising campus ventures and student founders with experienced IIT Kharagpur alumni mentors and domain advisors.</p>

  <p>Over recent cohorts, IIT Kharagpur ventures such as Garuda Aerospace, Heltar, Infinity Box, BluPower, and Hoopy have scaled from early campus prototypes into backed enterprises. Guided mentorship from seasoned alumni plays a transformative role in helping early teams validate problem-market fit, refine GTM strategy, and prepare for institutional fundraising.</p>

  <p><strong>Mentorship Structure (Low-Friction &amp; Flexible):</strong></p>
  <ul style="padding-left: 20px; margin: 10px 0;">
    <li><strong>Curated Matching:</strong> 1&ndash;2 vetted campus startups matched specifically to your industry and functional expertise</li>
    <li><strong>Flexible Format:</strong> Virtual 1-on-1 advisory check-ins (30&ndash;45 minutes) scheduled completely around your availability</li>
    <li><strong>Demo Day &amp; KEM Access:</strong> Priority invitations to campus pitch showcases and KGP Entrepreneurs Meet roundtables</li>
  </ul>

  <p>If you would be open to joining our <strong>Alumni Advisory &amp; Mentorship Network</strong>, simply reply to this email with your preferred domain areas and availability, and our team will share the shortlisted startup profiles with you.</p>

  <p>Warm regards,<br/>
  <strong>Startups &amp; Alumni Relations (SnA)</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
        "follow_ups": [
            {
                "delay_days": 4,
                "condition": "no_reply",
                "subject_template": "Re: [E-Cell, IIT Kharagpur]: Invitation to Mentor IIT Kharagpur Student & Early-Stage Startups",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Alumnus/Alumna") }},</p>

  <p>Warm greetings from E-Cell, IIT Kharagpur!</p>

  <p>Following up gently on our invitation to join our <strong>Alumni Startup Mentorship Network</strong>. Even 1&ndash;2 virtual advisory calls with a matched campus venture can make a lasting difference to young KGPian founders. Please let us know if we may share a few startup briefs aligned with your domain!</p>

  <p>Warm regards,<br/>
  <strong>Startups &amp; Alumni Relations (SnA)</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
            },
        ],
    },
    {
        "name": "SnA: Startups Relations — Flagship Startup Showcase, Pitching & VC Connect",
        "category": PORTFOLIO_SNA,
        "format": "html",
        "file_path": "",
        "subject_template": "[E-Cell, IIT Kharagpur]: Invitation for Your Startup — VC Connect & Flagship Showcase",
        "body": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Founder") }},</p>

  <p>Greetings from the <strong>Entrepreneurship Cell, IIT Kharagpur</strong>!</p>

  <p>I hope this email finds you well. Reaching out from the <strong>Startups &amp; Alumni Relations (SnA)</strong> portfolio at E-Cell, IIT Kharagpur, we would love to invite your startup to participate in our upcoming <strong>Startup Showcase, Investor Connect, and Ecosystem Initiatives</strong>.</p>

  <p>E-Cell, IIT Kharagpur connects high-potential startups across India with <strong>80+ partnering venture capital firms and angel networks</strong> (including Accel, Antler, WestBridge Capital, 100X.VC, IvyCap Ventures, Alteria Capital, and Ankur Capital), <strong>USD 8 Mn+ in partner cloud/legal/SaaS perks</strong>, and showcase visibility before <strong>4,000+ summit delegates and enterprise leaders</strong>.</p>

  <p><strong>Key Opportunities for Participating Startups:</strong></p>
  <ul style="padding-left: 20px; margin: 10px 0;">
    <li><strong>1-on-1 Investor &amp; Mentor Clinics:</strong> Direct feedback and fundraising connect with leading VCs and seasoned alumni operators</li>
    <li><strong>Product Expo &amp; Campus Showcase:</strong> Live product demonstration before investors, corporate partners, national media, and top engineering talent</li>
    <li><strong>Startup Services &amp; Hiring Access:</strong> Access to discounted partner credits and talent outreach at IIT Kharagpur</li>
  </ul>

  <p>If you are interested in showcasing your venture or exploring fundraising and mentorship tracks with us, please reply to this email and our team will share the onboarding details right away.</p>

  <p>Best regards,<br/>
  <strong>Startups &amp; Alumni Relations (SnA)</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
        "follow_ups": [
            {
                "delay_days": 3,
                "condition": "no_reply",
                "subject_template": "Re: [E-Cell, IIT Kharagpur]: Invitation for Your Startup — VC Connect & Flagship Showcase",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Founder") }},</p>

  <p>Greetings from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>Just following up on our invitation for your startup to join our <strong>VC Connect &amp; Flagship Startup Showcase</strong>. As we are shortlisting ventures for investor clinics and exhibition slots, let us know if you would like our team to share the fast-track registration details!</p>

  <p>Best regards,<br/>
  <strong>Startups &amp; Alumni Relations (SnA)</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
            },
        ],
    },

    # =========================================================================
    # 3. Events (MAS, SBC, EOA, and GES across all domain tracks)
    # =========================================================================
    {
        "name": "Events: Million-At-Stake (MAS) — Investor Panel Invitation",
        "category": PORTFOLIO_EVENTS,
        "format": "html",
        "file_path": "",
        "subject_template": "[E-Cell, IIT Kharagpur]: Invitation to Join the Investor Panel for Million-At-Stake",
        "body": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Investor") }},</p>

  <p>Greetings from the <strong>Entrepreneurship Cell, IIT Kharagpur</strong>!</p>

  <p>Entrepreneurship Cell, IIT Kharagpur is one of the largest non-profit student-run entrepreneurship organizations in the country, carrying forward a proud legacy of cultivating innovation and venture creation across India.</p>

  <p><strong>Million-At-Stake (MAS)</strong> is a flagship live-funding initiative of Entrepreneurship Cell, IIT Kharagpur designed to streamline one of the most critical stages of building a startup: fundraising. Seeing participation from top-tier startups across the country, the platform offers an exceptional opportunity for investors like you to evaluate and invest in high-growth ventures.</p>

  <p>Conducted on the IIT Kharagpur campus during the <strong>Global Entrepreneurship Summit (GES)</strong> &mdash; India&rsquo;s largest student-level international corporate and entrepreneurial summit &mdash; Million-At-Stake follows a rigorous multi-stage curation process:</p>
  <ul style="padding-left: 20px; margin: 10px 0;">
    <li>Amongst thousands of registered startups, only a select cohort of high-potential ventures is shortlisted after rigorous screening rounds led by our scrutinizing VC partners.</li>
    <li>Thorough due diligence and background checks are completed by our scrutinizing and legal partners prior to presenting finalists to the investor panel.</li>
    <li>On event day, each shortlisted startup receives <strong>30 minutes for pitching</strong>, followed by <strong>15 minutes of live investment term negotiation</strong> on the spot, with startups raising up to <strong>INR 10 million</strong> &mdash; E-Cell, IIT Kharagpur&rsquo;s very own Shark Tank!</li>
  </ul>

  <p><strong>Distinguished panelists across previous editions of Million-At-Stake include:</strong></p>
  <ul style="padding-left: 20px; margin: 10px 0;">
    <li><strong>Yagnesh Sangrajka</strong> (Founder &amp; CFO, 100X.VC)</li>
    <li><strong>Shreyansh Singhal</strong> (AVP, Ankur Capital Fund)</li>
    <li><strong>Ankit Agarwal</strong> (Managing Partner, Alteria Capital Advisors LLP)</li>
    <li><strong>Vikrant Varshney</strong> (Managing Partner, SucSEED Innovation Fund)</li>
    <li><strong>Bhawna Bhatnagar</strong> (Co-founder, We Founder Circle)</li>
    <li><strong>Abdul Paravengal</strong> (MD, Pulse 63 Ventures)</li>
    <li><strong>Tej Kapoor</strong> (Managing Partner, IvyCap Ventures)</li>
    <li><strong>Ankur Shah</strong> (Vice President, Patni Financial Advisors)</li>
    <li><strong>Deepak Daftari</strong> (Co-founder, We Founder Circle)</li>
    <li><strong>Puru Modani</strong> (Director, The Marwari Angels)</li>
    <li><strong>Tushar Agarwal</strong> (Partner, Dexter Angels)</li>
  </ul>

  <p>Across recent editions of Million-At-Stake, participating cohorts have secured cumulative investments of <strong>INR 18.7 million</strong> and <strong>INR 12 million</strong>, while ventures such as <strong>Atreya Innovations</strong> and <strong>Genexis Biotech</strong> collectively attracted <strong>INR 10.5 million</strong>. Notably, IIT Kharagpur startup <strong>Hoopy</strong> secured its initial investment at MAS and went on to raise <strong>USD 500.7K</strong> across subsequent rounds, while past MAS finalist <strong>Garuda Aerospace</strong> has raised multi-million-dollar institutional funding.</p>

  <p>We believe your extensive investment track record and domain expertise make you an ideal voice on our <strong>Panel of Investors</strong>, offering invaluable perspective to the next generation of category-defining founders.</p>

  <p>We would be honored and deeply grateful if you would consent to join our investor panel. If you have any questions or require further details, please feel free to reach out by replying to this email.</p>

  <p>Looking forward to your positive response.</p>

  <p>Warm regards,<br/>
  <strong>Events Portfolio</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
        "follow_ups": [
            {
                "delay_days": 3,
                "condition": "no_reply",
                "subject_template": "Following up on our Million-At-Stake investor invitation",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Investor") }},</p>

  <p>We are following up on our invitation for you to participate on the <strong>Investor Panel</strong> at <strong>Million-At-Stake (MAS)</strong>, hosted by Entrepreneurship Cell, IIT Kharagpur. We would be honored to have you join our panel of VCs and angel investors evaluating due-diligence-vetted startups.</p>

  <p>Please let us know if you are interested or if we may share our shortlisted startup thesis and event brief for your review.</p>

  <p>Thanks and regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
            },
            {
                "delay_days": 5,
                "condition": "no_reply",
                "subject_template": "Final follow-up on our Million-At-Stake investor invitation",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Investor") }},</p>

  <p>We wanted to check once more whether you would be interested in participating on the Investor Panel at <strong>Million-At-Stake (MAS)</strong>. If your schedule does not permit this edition, we completely understand &mdash; even a brief reply would help our team plan panel allocations accordingly.</p>

  <p>Thanks and regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
            },
        ],
    },
    {
        "name": "Events: Startup Boot Camp (SBC) — Mentor Invitation",
        "category": PORTFOLIO_EVENTS,
        "format": "html",
        "file_path": "",
        "subject_template": "[E-Cell, IIT Kharagpur]: Invitation as a Mentor for Startup Boot Camp",
        "body": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Sir/Ma'am") }},</p>

  <p>Greetings from the Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>We are reaching out from the <strong>Entrepreneurship Cell, IIT Kharagpur</strong> to invite you to join us as a <strong>Mentor</strong> for our upcoming <strong>Startup Boot Camp</strong>.</p>

  <p><strong>Startup Boot Camp</strong> is a structured venture-mentoring initiative offering startups on campus a dedicated opportunity to connect with accomplished professionals like you across diverse sectors. Your mentorship and practical guidance will equip participating founders with actionable insights into building, validating, and presenting their enterprises.</p>

  <p><strong>Brief overview of the Startup Boot Camp structure:</strong></p>
  <ol style="padding-left: 20px; margin: 10px 0;">
    <li><strong>First Round:</strong> Online one-on-one mentorship sessions matching participating startups with mentors aligned to their sector.</li>
    <li><strong>Second Round:</strong> Startups receive dedicated execution time to implement mentor recommendations, followed by structured progress evaluations during the second round of online mentoring.</li>
    <li><strong>Final Round:</strong> Shortlisted startups pitch and present their refined ventures before the panel of mentors and judges, with the top three startups rewarded with cash prizes.</li>
  </ol>

  <p>We would be delighted to have you onboard as a mentor. You are welcome to participate flexibly during the online mentoring rounds, and we would also be honored to host your presence during the <strong>Offline Finale Round</strong> on campus should your schedule allow.</p>

  <p>Beyond founder mentorship, the sessions foster meaningful ecosystem networking while bringing emerging ideas, deep-tech concepts, and student innovations directly to our mentors and guests.</p>

  <p>We kindly request you to share your availability and preferred mode of participation (online / offline) so that our team can coordinate the mentoring sessions seamlessly.</p>

  <p>We look forward to your positive response and to having you as a part of Startup Boot Camp!</p>

  <p>Best Regards,<br/>
  <strong>Events Portfolio</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
        "follow_ups": [
            {
                "delay_days": 3,
                "condition": "no_reply",
                "subject_template": "Re: [E-Cell, IIT Kharagpur]: Invitation as a Mentor for Startup Boot Camp",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Sir/Ma'am") }},</p>

  <p>Greetings from the Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>I hope you are doing well. We are writing to follow up on our previous email regarding our invitation to you as a <strong>Mentor</strong> for <strong>Startup Boot Camp</strong>.</p>

  <p>We would be honored to have you join us and share your experience and insights with our participating campus startups. Your guidance would be highly valuable to the teams as they develop and refine their ideas.</p>

  <p>We would be grateful if you could let us know your availability for the mentoring sessions so that we can plan the schedule around your convenience.</p>

  <p>Looking forward to your response, and please feel free to reach out if you need any additional information.</p>

  <p>Best Regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
            },
            {
                "delay_days": 4,
                "condition": "no_reply",
                "subject_template": "Final Follow-Up: Mentor Invitation for Startup Boot Camp – E-Cell, IIT Kharagpur",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Sir/Ma'am") }},</p>

  <p>Greetings from the Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>We are writing to follow up once again regarding our invitation for you to be a <strong>Mentor</strong> at <strong>Startup Boot Camp</strong>.</p>

  <p>As we are currently finalizing the mentor-startup pairings and mentoring schedule, we would be grateful if you could share your availability at your convenience. We completely understand that you may have a busy schedule, and even a brief confirmation regarding your availability will help our team plan the sessions accordingly.</p>

  <p>Looking forward to hearing from you, and please feel free to reach out with any queries.</p>

  <p>Best Regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
            },
        ],
    },
    {
        "name": "Events: Entrepre-On-Air (EOA) — Official Podcast Guest Invitation",
        "category": PORTFOLIO_EVENTS,
        "format": "html",
        "file_path": "",
        "subject_template": "[E-Cell, IIT Kharagpur]: Invitation to Feature as a Guest on Entrepre-On-Air",
        "body": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Guest") }},</p>

  <p>Greetings from the Entrepreneurship Cell, IIT Kharagpur.</p>

  <p>We are reaching out from the <strong>Entrepreneurship Cell, IIT Kharagpur (E-Cell)</strong>, one of the largest student-run organizations in India dedicated to fostering innovation and entrepreneurship among students and aspiring founders.</p>

  <p>We are delighted to invite you as a featured guest on <strong>Entrepre-On-Air</strong>, the official podcast of E-Cell, IIT Kharagpur. The podcast features in-depth conversations with accomplished entrepreneurs and industry leaders on their journeys and experiences &mdash; including the origin of their ventures, the challenges they overcame, the pivotal decisions they made, and the lessons they would pass on to the next generation of founders. Our listeners comprise students, aspiring founders, and early-stage entrepreneurs across India, for whom a first-hand account from an established leader such as yourself would be of immense value.</p>

  <p><strong>Proposed details of the podcast episode:</strong></p>
  <ul style="padding-left: 20px; margin: 10px 0;">
    <li><strong>Format:</strong> A conversational interview of approximately 30&ndash;40 minutes</li>
    <li><strong>Mode:</strong> Online / In-person at IIT Kharagpur (recorded completely at your convenience)</li>
    <li><strong>Discussion Areas:</strong> Your entrepreneurial journey, key milestones and challenges, and your advice for young entrepreneurs (a list of indicative questions will be shared with you well in advance)</li>
  </ul>

  <p>If you are interested in joining us, we would be grateful if you could share a few dates and times that suit your schedule, and our production team will coordinate all technical and recording arrangements seamlessly. We would also be glad to provide any additional information you may require.</p>

  <p>We thank you for taking the time to consider our request and look forward to the possibility of hosting you.</p>

  <p>Yours sincerely,<br/>
  <strong>Events Portfolio</strong><br/>
  Entrepreneurship Cell, IIT Kharagpur</p>
</div>""",
        "follow_ups": [
            {
                "delay_days": 4,
                "condition": "no_reply",
                "subject_template": "Re: [E-Cell, IIT Kharagpur]: Invitation to Feature as a Guest on Entrepre-On-Air",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Guest") }},</p>

  <p>Greetings from the Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>I hope you are doing well. We are writing to kindly follow up on our invitation to host you on <strong>Entrepre-On-Air</strong>, the official podcast of E-Cell, IIT Kharagpur.</p>

  <p>The recording takes only 30&ndash;40 minutes (online or in-person at your convenience), and we share the discussion outline in advance to keep preparation effortless. Please let us know if we may coordinate a suitable recording slot with your calendar.</p>

  <p>Yours sincerely,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
            },
            {
                "delay_days": 5,
                "condition": "no_reply",
                "subject_template": "Final Check-In: Entrepre-On-Air Podcast Guest Invitation – E-Cell, IIT Kharagpur",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Dear {{ name | default("Guest") }},</p>

  <p>Warm greetings from Entrepreneurship Cell, IIT Kharagpur!</p>

  <p>Checking in once more regarding our invitation to feature your story on <strong>Entrepre-On-Air</strong>. We completely understand your busy schedule &mdash; even a brief note on whether you might have availability in the coming weeks would help our team plan upcoming episodes.</p>

  <p>Yours sincerely,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
            },
        ],
    },
    {
        "name": "Events: GES Guest Speaker — Flagship Summit Invitation (General Keynote)",
        "category": PORTFOLIO_EVENTS,
        "format": "html",
        "file_path": "",
        "subject_template": "[Entrepreneurship Cell, IIT Kharagpur]: Invitation as a Guest Speaker for Global Entrepreneurship Summit",
        "body": _ges_initial_body(
            "Keynote & Leadership Conclave",
            "Your exemplary journey and leadership insights would be invaluable to our audience, inspiring thousands of young minds to pursue high-impact innovation. We would be deeply honored to have you share your experiences and perspectives on navigating opportunities and challenges in the evolving entrepreneurial ecosystem.",
        ),
        "follow_ups": [
            *_ges_follow_ups_compact("Keynote & Leadership Conclave"),
            {
                "delay_days": 5,
                "condition": "no_reply",
                "subject_template": "Gentle Check-In: GES Guest Speaker Invitation – IIT Kharagpur",
                "body_template": """<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14.5px; line-height: 1.68; color: #1e293b; max-width: 660px;">
  <p>Hello {{ name | default("Sir/Ma'am") }},</p>

  <p>Warm greetings from IIT Kharagpur!</p>

  <p>I hope everything is going well. This is a gentle follow-up to check if there might be any update regarding our invitation to speak at the <strong>Global Entrepreneurship Summit (GES)</strong>. Should your schedule require specific timing or format accommodations, our team will gladly tailor the session around your convenience, and even a brief confirmation or decline will help us proceed respectfully.</p>

  <p>Warm regards,<br/>
  <strong>Entrepreneurship Cell, IIT Kharagpur</strong></p>
</div>""",
            },
        ],
    },
    {
        "name": "Events: GES Guest Speaker — Technology & DeepTech Track",
        "category": PORTFOLIO_EVENTS,
        "format": "html",
        "file_path": "",
        "subject_template": "[Entrepreneurship Cell, IIT Kharagpur]: Invitation as a Guest Speaker (Technology Track) for Global Entrepreneurship Summit",
        "body": _ges_initial_body(
            "Technology & DeepTech Conclave",
            "Under our dedicated <strong>Technology &amp; DeepTech Track</strong>, we convene engineering pioneers, AI architects, and deep-tech leaders shaping next-generation computing and digital infrastructure. Your exemplary technological leadership and perspective on building scalable tech-first systems would be invaluable to thousands of aspiring builders and researchers at IIT Kharagpur.",
        ),
        "follow_ups": _ges_follow_ups_compact("Technology & DeepTech Track"),
    },
    {
        "name": "Events: GES Guest Speaker — Sustainability & ClimateTech Track",
        "category": PORTFOLIO_EVENTS,
        "format": "html",
        "file_path": "",
        "subject_template": "[Entrepreneurship Cell, IIT Kharagpur]: Invitation as a Guest Speaker (Sustainability Track) for Global Entrepreneurship Summit",
        "body": _ges_initial_body(
            "Sustainability & Climate Innovation Track",
            "Under our <strong>Sustainability &amp; Climate Innovation Track</strong>, GES spotlights leaders pioneering clean energy, circular manufacturing, ESG transformation, and green mobility. Your work at the intersection of sustainable impact and scalable enterprise would deeply inspire thousands of young engineers and climate-tech founders at IIT Kharagpur.",
        ),
        "follow_ups": _ges_follow_ups_compact("Sustainability & Climate Innovation Track"),
    },
    {
        "name": "Events: GES Guest Speaker — Entrepreneurship & Founders Track",
        "category": PORTFOLIO_EVENTS,
        "format": "html",
        "file_path": "",
        "subject_template": "[Entrepreneurship Cell, IIT Kharagpur]: Invitation as a Guest Speaker (Entrepreneurship Track) for Global Entrepreneurship Summit",
        "body": _ges_initial_body(
            "Entrepreneurship & Venture Building Track",
            "Under our flagship <strong>Entrepreneurship &amp; Venture Building Track</strong>, we spotlight visionary founders who have built enduring companies from zero to scale. Hearing your first-hand perspective on conviction, product-market fit, capital allocation, and resilient leadership would be transformative for thousands of aspiring founders in attendance.",
        ),
        "follow_ups": _ges_follow_ups_compact("Entrepreneurship & Venture Building Track"),
    },
    {
        "name": "Events: GES Guest Speaker — Corporate & Industry Leadership Track",
        "category": PORTFOLIO_EVENTS,
        "format": "html",
        "file_path": "",
        "subject_template": "[Entrepreneurship Cell, IIT Kharagpur]: Invitation as a Guest Speaker (Corporate Track) for Global Entrepreneurship Summit",
        "body": _ges_initial_body(
            "Corporate & Enterprise Leadership Track",
            "Under our <strong>Corporate &amp; Enterprise Leadership Track</strong>, GES brings together CXOs, Managing Directors, and institutional leaders driving large-scale transformation, enterprise innovation, and startup-corporate synergy. Your executive insights on steering organizations across changing global markets would immensely enrich our delegates.",
        ),
        "follow_ups": _ges_follow_ups_compact("Corporate & Enterprise Leadership Track"),
    },
    {
        "name": "Events: GES Guest Speaker — Product & Consumer Innovation Track",
        "category": PORTFOLIO_EVENTS,
        "format": "html",
        "file_path": "",
        "subject_template": "[Entrepreneurship Cell, IIT Kharagpur]: Invitation as a Guest Speaker (Product Track) for Global Entrepreneurship Summit",
        "body": _ges_initial_body(
            "Product & Design Leadership Track",
            "Under our dedicated <strong>Product &amp; Consumer Innovation Track</strong>, we bring together Chief Product Officers and product builders behind high-velocity digital products. Your insights on customer discovery, product strategy, user experience, and scaling product-led growth would resonate strongly with IIT Kharagpur&rsquo;s community of builders.",
        ),
        "follow_ups": _ges_follow_ups_compact("Product & Consumer Innovation Track"),
    },
    {
        "name": "Events: GES Guest Speaker — Marketing, Brand & Growth Track",
        "category": PORTFOLIO_EVENTS,
        "format": "html",
        "file_path": "",
        "subject_template": "[Entrepreneurship Cell, IIT Kharagpur]: Invitation as a Guest Speaker (Marketing Track) for Global Entrepreneurship Summit",
        "body": _ges_initial_body(
            "Marketing, Brand & Growth Track",
            "Under our <strong>Marketing, Brand &amp; Growth Track</strong>, GES convenes CMOs, brand architects, and growth leaders redefining category storytelling, consumer trust, and go-to-market execution. Your expertise in building iconic brands and high-impact growth engines would offer extraordinary takeaways for our founders and delegates.",
        ),
        "follow_ups": _ges_follow_ups_compact("Marketing, Brand & Growth Track"),
    },
]
