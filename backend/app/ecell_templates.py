"""Curated Outreach Template Library for Entrepreneurship Cell, IIT Kharagpur.

Covers all core E-Cell IIT Kharagpur portfolios across the academic year:
- Startup Outreach (GES Startup Camp, Intern Carnival, Product Expo, Empresario, LSM, SSP/STARTIN)
- Speaker & Jury (GES Keynotes, Sector Panels, EAD City Drives, Empresario Finale, Million at Stake)
- Alumni Approach (KGP Alumni Founders, Alumni VCs/Angels, Cohort Mentors, Warm Advisory)
- Associations & EAD (EAD Host Colleges, Incubators/Accelerators, Student E-Cell Delegations, Media)
- VC & Sponsorship (Corporate Title/Track Sponsors, VC & Angel Conclave)
- Follow-Up Sequences (3-Day Bump, Deck/Schedule Check-in, Polite Closing the Loop)

Authored following strict human-voice copywriting guidelines: concrete IIT Kharagpur
details, concise paragraphs, zero em dashes, blank-cell fallback merge filters,
and Spintax variations for strong inbox deliverability.
"""
from __future__ import annotations

from typing import Any


def _wrap_ecell_email(paragraphs: list[str], signoff_role: str = "Corporate & External Relations") -> str:
    body_blocks = "\n".join(
        f'<p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;color:#1e293b;">{p}</p>'
        for p in paragraphs
    )
    return (
        '<div style="font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif;color:#1e293b;max-width:620px;">\n'
        f"{body_blocks}\n"
        '<p style="margin:18px 0 14px 0;font-size:14px;line-height:1.6;color:#1e293b;">'
        "{Warm regards|Best regards},<br/>"
        "<strong>Entrepreneurship Cell, IIT Kharagpur</strong><br/>"
        f'<span style="font-size:12px;color:#475569;">{signoff_role} | Indian Institute of Technology Kharagpur</span>'
        "</p>\n"
        '<p style="margin:18px 0 0 0;padding-top:12px;border-top:1px solid #e2e8f0;font-size:11px;line-height:1.5;color:#64748b;">'
        'If this is not relevant to you, <a href="{{ unsubscribe_url }}" style="color:#475569;text-decoration:underline;">unsubscribe in one click</a> '
        'or reply with "{{ unsubscribe_keyword }}".'
        "</p>\n"
        "</div>"
    )


ECELL_TEMPLATES: list[dict[str, Any]] = [
    # =========================================================================
    # 1. STARTUP OUTREACH
    # =========================================================================
    {
        "name": "GES: Startup Camp & VC Connect Invite",
        "category": "Startup Outreach",
        "format": "html",
        "subject_template": "{Invitation to GES Startup Camp|Startup Camp at IIT Kharagpur}: {{ company_name or company or 'Your Team' }} x E-Cell IIT KGP",
        "body": _wrap_ecell_email(
            [
                '{Hi|Hello} {{ poc or (name | first_name("there")) }},',
                'I am writing from the Entrepreneurship Cell at IIT Kharagpur. We have been following what {{ company_name or company or "your team" }} is building in {{ sector | default("your space") }}, and we would love to host you on campus for <strong>Startup Camp</strong> during our annual <strong>Global Entrepreneurship Summit (GES)</strong>.',
                "Startup Camp brings selected seed and early-growth startups directly to the same table with active VC funds, angel networks, and corporate partners visiting IIT Kharagpur. Over two days on campus, participating founders get curated 1-on-1 investor slots and direct access to student engineering talent.",
                "{Would you be open to a quick 10-minute call this week to see if the investor roster fits your current roadmap?|Can I send over the 2-page Startup Camp deck and participating fund list?}",
            ],
            signoff_role="Startup Camp Team, Global Entrepreneurship Summit",
        ),
    },
    {
        "name": "GES: Intern Carnival Startup Hiring Invite",
        "category": "Startup Outreach",
        "format": "html",
        "subject_template": "{Hiring IIT Kharagpur interns for|Intern Carnival at GES}: {{ company_name or company or 'Startup' }} x IIT KGP",
        "body": _wrap_ecell_email(
            [
                '{Hi|Hello} {{ poc or (name | first_name("there")) }},',
                'Reaching out from Entrepreneurship Cell, IIT Kharagpur. During the Global Entrepreneurship Summit on campus, we run <strong>Intern Carnival</strong> to connect fast-moving startups with pre-screened IIT Kharagpur undergraduates and postgraduates across software, AI/ML, product, core engineering, and growth roles.',
                'If {{ company_name or company or "your startup" }} is planning summer or semester internship hiring, our team handles role circulation, resume shortlisting, and interview scheduling at zero agency fee.',
                "Reply with a quick yes if you would like the registration link and timeline, and I will share the details right away.",
            ],
            signoff_role="Intern Carnival & STARTIN Portfolio",
        ),
    },
    {
        "name": "GES: Product Expo Campus Showcase",
        "category": "Startup Outreach",
        "format": "html",
        "subject_template": "Product Expo booth at GES IIT Kharagpur for {{ company_name or company or 'your product' }}",
        "body": _wrap_ecell_email(
            [
                '{Hi|Hello} {{ poc or (name | first_name("there")) }},',
                'I am part of the student team organizing the <strong>Global Entrepreneurship Summit (GES)</strong> at IIT Kharagpur. Your product work at {{ company_name or company or "your company" }} stood out to us while shortlisting teams for this year\'s <strong>Product Expo</strong>.',
                "Product Expo sets up live demo booths in the central summit arena at IIT Kharagpur, visited by over 2,500 students, faculty from the Rajendra Mishra School of Engineering Entrepreneurship (RMSoEE), visiting investors, and tech media.",
                "If putting your product directly in front of early adopters and investors on campus sounds useful, let me know and I will send the booth specifications and dates.",
            ],
            signoff_role="Events & Product Expo Team, GES",
        ),
    },
    {
        "name": "Empresario: Global B-Model Pitching Invite",
        "category": "Startup Outreach",
        "format": "html",
        "subject_template": "{Empresario at IIT Kharagpur|Pitching opportunity for} {{ company_name or company or 'your venture' }}",
        "body": _wrap_ecell_email(
            [
                '{Hi|Hello} {{ poc or (name | first_name("there")) }},',
                'I am reaching out from Entrepreneurship Cell, IIT Kharagpur regarding <strong>Empresario</strong>, our annual global business model competition.',
                'Empresario runs dedicated tracks for early-stage ventures and deep-tech ideas. Shortlisted teams receive structured 1-on-1 mentoring from seasoned founders and VCs before pitching live at the Grand Finale at IIT Kharagpur for prize grants, incubation fast-tracks, and partner credits.',
                'Given what you are building at {{ company_name or company or "your venture" }}, I thought your team would be a strong contender. Shall I share the track brochure and round-one deadline?',
            ],
            signoff_role="Empresario Competition Team",
        ),
    },
    {
        "name": "LSM: Local Startups' Meet City Pitch Invite",
        "category": "Startup Outreach",
        "format": "html",
        "subject_template": "Local Startups' Meet in {{ city | default('your city') }}: E-Cell IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                '{Hi|Hello} {{ poc or (name | first_name("there")) }},',
                'Entrepreneurship Cell, IIT Kharagpur is bringing <strong>Local Startups\' Meet (LSM)</strong> to {{ city | default("your city") }} next month alongside our nationwide Entrepreneurship Awareness Drive.',
                "LSM is an invite-only city roundtable where regional founders pitch directly to visiting angel investors and VC principals, swap notes with fellow founders in {{ city | default('the city') }}, and compete for direct fast-track entry into the semi-finals of Empresario at IIT Kharagpur.",
                'We have a small number of pitching slots reserved for startups like {{ company_name or company or "yours" }}. Would you like me to hold a slot and send the venue details?',
            ],
            signoff_role="EAD & Local Startups' Meet Team",
        ),
    },
    {
        "name": "SSP & STARTIN: Startup Services & Talent Partnership",
        "category": "Startup Outreach",
        "format": "html",
        "subject_template": "{Partnering with IIT Kharagpur startups|SSP x} {{ company_name or company or 'Your Platform' }}",
        "body": _wrap_ecell_email(
            [
                '{Hi|Hello} {{ poc or (name | first_name("there")) }},',
                "I coordinate the <strong>Startup Services Program (SSP)</strong> at Entrepreneurship Cell, IIT Kharagpur. Through SSP, we equip student ventures, campus spin-offs, and Empresario finalists with vetted cloud, developer, legal, and payment credits.",
                'Many student founders at IIT Kharagpur ask for tools in your category early in their build cycle. We would love to list {{ company_name or company or "your platform" }} as an official SSP ecosystem partner for our upcoming cohort.',
                "Would a 15-minute call next week work to discuss a startup credit or onboarding tier for IIT Kharagpur founders?",
            ],
            signoff_role="Startup Services Program (SSP)",
        ),
    },
    # =========================================================================
    # 2. SPEAKER & JURY OUTREACH
    # =========================================================================
    {
        "name": "GES: Keynote & Fireside Speaker Invitation",
        "category": "Speaker & Jury",
        "format": "html",
        "subject_template": "Speaker Invitation: Global Entrepreneurship Summit, IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                'Dear {{ poc or (name | first_name("Speaker")) }},',
                "On behalf of the Entrepreneurship Cell at IIT Kharagpur, I am delighted to invite you as a featured speaker at the upcoming edition of the <strong>Global Entrepreneurship Summit (GES)</strong> on the IIT Kharagpur campus.",
                'GES is India\'s largest student-organized entrepreneurial summit, bringing together over 3,000 IIT Kharagpur students, early-stage founders, academicians, and investors. Your journey building {{ company_name or company or "in the ecosystem" }} offers practical lessons our student builders rarely find in textbooks.',
                "We are happy to structure the session as a 35-minute fireside chat followed by audience Q&A, and our team takes full care of travel, campus hospitality at the IIT Kharagpur Guest House, and scheduling around your calendar.",
                "Could we schedule a brief call with your office this week to check suitable dates?",
            ],
            signoff_role="Guest Lectures & Keynote Committee, GES",
        ),
    },
    {
        "name": "GES: Sector Panel Discussion Invitation",
        "category": "Speaker & Jury",
        "format": "html",
        "subject_template": "Panelist Invitation ({{ sector | default('Tech & Venture') }}): GES, IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                'Dear {{ poc or (name | first_name("there")) }},',
                'I am writing from Entrepreneurship Cell, IIT Kharagpur to invite you onto our <strong>{{ sector | default("Technology & Venture") }} Panel</strong> at the Global Entrepreneurship Summit (GES) at IIT Kharagpur.',
                'The 50-minute moderated panel brings together three to four operators and investors to discuss what actually works when scaling in {{ sector | default("India today") }}, from early customer validation to capital allocation.',
                "If your calendar allows a visit to Kharagpur (or a hybrid slot if travel is tight), I would be glad to share the panel brief, co-panelist lineup, and exact dates.",
            ],
            signoff_role="Conclaves & Panels Team, GES",
        ),
    },
    {
        "name": "EAD: Pan-India City Guest Speaker Invitation",
        "category": "Speaker & Jury",
        "format": "html",
        "subject_template": "Guest Speaker Invitation in {{ city | default('Your City') }}: EAD by E-Cell IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                'Dear {{ poc or (name | first_name("there")) }},',
                'Entrepreneurship Cell, IIT Kharagpur conducts the <strong>Entrepreneurship Awareness Drive (EAD)</strong> across more than 20 cities in India each autumn to introduce college students to real startup building.',
                'We are hosting the {{ city | default("regional") }} chapter of EAD before an auditorium of 600+ engineering and management students, and we would be honored to host you for a 30-minute keynote talk in {{ city | default("your city") }}.',
                "Since the drive takes place locally in {{ city | default('your city') }}, it requires only a two-hour window with zero outstation travel. Let me know if we may share the exact date and host auditorium details.",
            ],
            signoff_role="Entrepreneurship Awareness Drive (EAD)",
        ),
    },
    {
        "name": "Empresario: Grand Finale Jury & Mentor Invitation",
        "category": "Speaker & Jury",
        "format": "html",
        "subject_template": "Jury & Mentor Invitation: Empresario Grand Finale, IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                'Dear {{ poc or (name | first_name("there")) }},',
                "We are putting together the jury and mentorship panel for <strong>Empresario</strong>, IIT Kharagpur's annual global business model competition, and would love to invite you to evaluate finalists in the {{ track | default('Early-Stage Startup') }} track.",
                "Out of over 1,500 registrations nationwide, only the top 25 teams reach the Grand Finale during GES. Jury involvement includes either two virtual 45-minute mentoring calls in January or live pitch judging during finale weekend.",
                "Would you be open to joining the Empresario jury board this season? Happy to send the evaluation rubric and exact timeline.",
            ],
            signoff_role="Empresario Jury & Mentorship Desk",
        ),
    },
    {
        "name": "Million at Stake: Investor Jury & Live Deal Table",
        "category": "Speaker & Jury",
        "format": "html",
        "subject_template": "Investor Jury Invitation: Million at Stake at GES, IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                'Dear {{ poc or (name | first_name("there")) }},',
                'During the Global Entrepreneurship Summit at IIT Kharagpur, our flagship live-funding event <strong>Million at Stake</strong> puts pre-vetted, revenue-generating and deep-tech startups on stage before an active investment panel.',
                'Given {{ company_name or company or "your fund\'s" }} thesis in {{ sector | default("early-stage startups") }}, we would love to host you on the Million at Stake investor panel and share the pre-screened pitch deck book two weeks ahead of the summit.',
                "Please let me know if I can send over last year's deal-flow summary and this year's dates.",
            ],
            signoff_role="Investor Relations, Million at Stake",
        ),
    },
    # =========================================================================
    # 3. ALUMNI APPROACH
    # =========================================================================
    {
        "name": "Alumni Founder: GES Campus Homecoming & Talk",
        "category": "Alumni Approach",
        "format": "html",
        "subject_template": "{From campus at KGP|Inviting you back to IIT Kharagpur}: GES Alumni Founder Session",
        "body": _wrap_ecell_email(
            [
                'Dear {{ poc or (name | first_name("KGPian")) }},',
                'Greetings from Kharagpur! I am a current student member at <strong>Entrepreneurship Cell, IIT Kharagpur</strong>. Students on campus regularly bring up {{ company_name or company or "your venture" }} when talking about KGP alumni who took the leap into building from scratch.',
                "We would love to welcome you back to campus this February for the <strong>Global Entrepreneurship Summit (GES)</strong> for an Alumni Founder Fireside session and an informal evening mixer with student builders from RMSoEE and E-Cell.",
                "Our team handles all flights, Kolkata-to-Kharagpur cab transfers, and Technology Guest House stay. Would your schedule allow a trip back to KGP this winter?",
            ],
            signoff_role="Alumni Relations Wing",
        ),
    },
    {
        "name": "Alumni Investor & VC: Startup Camp & Empresario Jury",
        "category": "Alumni Approach",
        "format": "html",
        "subject_template": "KGP Alumni in Venture: Startup Camp & Empresario at IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                'Dear {{ poc or (name | first_name("there")) }},',
                'Hope you are doing well. I am writing from Entrepreneurship Cell, IIT Kharagpur as we curate our KGP Alumni Investor circle for <strong>GES Startup Camp</strong> and the <strong>Empresario</strong> finale.',
                'Over 40 campus teams and early alumni startups are pitching this season across AI, hardware, climate, and B2B SaaS. Having someone from {{ company_name or company or "your fund" }} who knows the IIT Kharagpur ecosystem firsthand makes a massive difference to first-time student founders.',
                "Even if an in-person campus visit is tough right now, we would be grateful to share our top 15 KGP founder decks with you or host you for a virtual portfolio review. Let me know what works best.",
            ],
            signoff_role="Alumni & Venture Network",
        ),
    },
    {
        "name": "Alumni Mentorship: Cohort Office Hours for KGP Founders",
        "category": "Alumni Approach",
        "format": "html",
        "subject_template": "60-minute office hours for IIT Kharagpur student founders?",
        "body": _wrap_ecell_email(
            [
                '{Hi|Dear} {{ poc or (name | first_name("there")) }},',
                "Reaching out from E-Cell IIT Kharagpur. Right now we are working closely with 18 student teams building early prototypes on campus who are stuck on practical zero-to-one questions around customer discovery, pricing, and early hiring.",
                'Because of your background at {{ company_name or company or "your company" }}, two of our teams specifically hoped to learn from you. Could we book a single 60-minute virtual office-hour block (three 20-minute 1-on-1s) on a weekend that suits you next month?',
                "Zero prep needed on your end. We send crisp one-page briefs 48 hours before the call.",
            ],
            signoff_role="Campus Startup Mentorship Initiative",
        ),
    },
    {
        "name": "Alumni Warm Intro & Guidance Request",
        "category": "Alumni Approach",
        "format": "html",
        "subject_template": "Quick advice from a fellow KGPian | E-Cell IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                '{Hi|Dear} {{ poc or (name | first_name("there")) }},',
                "I am a student coordinator at Entrepreneurship Cell, IIT Kharagpur ({{ batch | default('current') }} team). I found your profile while researching KGP alumni leading teams at {{ company_name or company or 'top technology companies' }}.",
                "We are expanding our industry and startup partnerships ahead of GES and Empresario this semester. If you have 10 minutes over the coming week, I would really appreciate your candid advice on who best to approach at {{ company_name or company or 'your organization' }} (or two pointers on structuring our pitch).",
                "Totally understand if your week is packed. Even a two-line reply pointing us in the right direction helps a lot.",
            ],
            signoff_role="Student Coordinator",
        ),
    },
    # =========================================================================
    # 4. ASSOCIATIONS, COLLEGES, INCUBATORS & MEDIA
    # =========================================================================
    {
        "name": "EAD: Host College & Campus Association Proposal",
        "category": "Associations & EAD",
        "format": "html",
        "subject_template": "Hosting Entrepreneurship Awareness Drive (EAD) with {{ college | default('Your Institution') }} | E-Cell IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                'Dear {{ poc or (name | first_name("Coordinator")) }},',
                'Greetings from <strong>Entrepreneurship Cell, IIT Kharagpur</strong>. Every October, we organize our flagship nationwide initiative, the <strong>Entrepreneurship Awareness Drive (EAD)</strong>, across 20+ cities to bring startup founders, VCs, and workshops directly to partner campuses.',
                'As we finalize our {{ city | default("city") }} chapter, we would love to partner with <strong>{{ college | default("your institution") }}</strong> as the official Host Partner.',
                "E-Cell IIT Kharagpur curates the entire speaker lineup, national outreach, and certification, while the host institution provides auditorium infrastructure and local student coordination, along with priority delegation passes to GES at IIT Kharagpur.",
                "Could we schedule a 15-minute call with your faculty advisor or student E-Cell lead this week to share the MoU draft?",
            ],
            signoff_role="Public Relations & EAD Coordination",
        ),
    },
    {
        "name": "Incubator & Accelerator Partner: Empresario Track",
        "category": "Associations & EAD",
        "format": "html",
        "subject_template": "Ecosystem & Incubation Partnership: {{ company_name or company or 'Incubator' }} x Empresario, IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                'Dear {{ poc or (name | first_name("there")) }},',
                "I am reaching out from Entrepreneurship Cell, IIT Kharagpur regarding an Outreach and Incubation Partnership for <strong>Empresario</strong>, our annual global business model competition.",
                'Each year, Empresario screens over 1,500 early-stage teams across DeepTech, Sustainability, Fintech, and SaaS. Partnering with <strong>{{ company_name or company or "your incubator" }}</strong> lets us co-brand regional screening rounds, fast-track top finalists for your incubation cohort evaluation, and cross-share mentorship workshops.',
                "Shall I share our concise 2-page Ecosystem Association deliverable sheet for your review?",
            ],
            signoff_role="Strategic Associations, Empresario",
        ),
    },
    {
        "name": "College E-Cell Delegation Invite for GES",
        "category": "Associations & EAD",
        "format": "html",
        "subject_template": "Official Student Delegation Invite for {{ college | default('Your E-Cell') }}: GES, IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                '{Hi|Hello} {{ poc or (name | first_name("Team")) }},',
                "Greetings from Entrepreneurship Cell, IIT Kharagpur! Registrations are now open for student delegations to the <strong>Global Entrepreneurship Summit (GES)</strong> at our Kharagpur campus.",
                'We would love to host an official delegation from <strong>{{ college | default("your college\'s E-Cell") }}</strong>. Visiting delegations get full access to keynote conclaves, hands-on venture workshops, Intern Carnival, Product Expo, campus accommodation, and our annual Inter-College E-Cell Leaders Roundtable.',
                "Group contingent fee waivers are available for delegations of 10 or more students. Reply here if you would like the Campus Contingent brochure and registration code.",
            ],
            signoff_role="Publicity & Contingent Relations, GES",
        ),
    },
    {
        "name": "Media & Ecosystem Coverage Partnership (GES & Empresario)",
        "category": "Associations & EAD",
        "format": "html",
        "subject_template": "Media Association Proposal: {{ company_name or company or 'Editorial Team' }} x E-Cell IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                '{Hi|Hello} {{ poc or (name | first_name("there")) }},',
                "I lead Media & Public Relations at Entrepreneurship Cell, IIT Kharagpur. This season, our twin flagships, the <strong>Global Entrepreneurship Summit (GES)</strong> and <strong>Empresario</strong>, bring together 50+ prominent founders and VCs, 150+ exhibiting startups, and student delegates from 300+ colleges across India.",
                'We would love to onboard <strong>{{ company_name or company or "your publication" }}</strong> as an Official Media Partner, offering exclusive 1-on-1 speaker press-room access, first-look stories on Empresario and Million at Stake winners, and prominent brand visibility across our campus and digital channels (150k+ reach).',
                "Would you be open to a quick call this week to customize the barter deliverables?",
            ],
            signoff_role="Media & Public Relations",
        ),
    },
    # =========================================================================
    # 5. CORPORATE SPONSORSHIP & VENTURE CAPITAL
    # =========================================================================
    {
        "name": "GES & Empresario: Corporate Title & Track Sponsorship",
        "category": "VC & Sponsorship",
        "format": "html",
        "subject_template": "Partnership Proposal: {{ company_name or company or 'Corporate' }} x Entrepreneurship Cell, IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                'Dear {{ poc or (name | first_name("there")) }},',
                "I am writing from the Corporate Relations team at <strong>Entrepreneurship Cell, IIT Kharagpur</strong>. Across the year, our initiatives (EAD across 20+ cities, Empresario with 1,500+ startup teams, and the Global Entrepreneurship Summit on the IIT Kharagpur campus) reach over 100,000 builders, developers, and early-stage founders nationwide.",
                'We see a strong fit with <strong>{{ company_name or company or "your organization" }}</strong> for a Title or Track Partnership, whether your priority is developer adoption through a custom hackathon/case statement, direct branding among IIT Kharagpur talent, or curated enterprise-startup pilots.',
                "May I share our 2026-27 Corporate Sponsorship Brochure and set up a 15-minute introductory call with your brand or developer-relations team?",
            ],
            signoff_role="Corporate & Sponsor Relations",
        ),
    },
    {
        "name": "Venture Capital & Angel Network Conclave Invite",
        "category": "VC & Sponsorship",
        "format": "html",
        "subject_template": "{VC Conclave & Deal-Flow Access|Investor Connect at IIT Kharagpur}: {{ company_name or company or 'Fund' }} x E-Cell IIT KGP",
        "body": _wrap_ecell_email(
            [
                'Dear {{ poc or (name | first_name("there")) }},',
                "Entrepreneurship Cell, IIT Kharagpur is hosting our annual <strong>Investor-Startup Conclave</strong> during the Global Entrepreneurship Summit, alongside the final rounds of Empresario and Million at Stake.",
                'Participating partners from funds like {{ company_name or company or "yours" }} receive pre-filtered deal-flow books across DeepTech, AI, Hardware, and B2B SaaS (sourced from IIT Kharagpur labs, RMSoEE, STEP, and pan-India LSM chapters), plus private 1-on-1 meeting rooms during Startup Camp.',
                "Let me know if you or a colleague on the investment team would like to join us on campus or receive the curated finalist pitch book.",
            ],
            signoff_role="Venture Capital & Investor Relations",
        ),
    },
    # =========================================================================
    # 6. HIGH-CONVERTING THREADED FOLLOW-UPS
    # =========================================================================
    {
        "name": "E-Cell Follow-up 1: Short 3-Day Thread Bump",
        "category": "Follow-Up Sequences",
        "format": "html",
        "subject_template": "Re: Connecting from E-Cell IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                '{Hi|Hello} {{ poc or (name | first_name("there")) }},',
                "Floating this back to the top of your inbox in case my earlier note got buried in a busy week.",
                "Even a quick yes or a pointer to the right teammate at {{ company_name or company or 'your end' }} would be super helpful, and I can send over a concise 2-page brief right away.",
            ],
            signoff_role="Entrepreneurship Cell, IIT Kharagpur",
        ),
    },
    {
        "name": "E-Cell Follow-up 2: Brochure & Schedule Check-in",
        "category": "Follow-Up Sequences",
        "format": "html",
        "subject_template": "Re: Quick check-in from IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                '{Hi|Hello} {{ poc or (name | first_name("there")) }},',
                "Following up once more as we lock in the final external roster at Entrepreneurship Cell, IIT Kharagpur over the next few days.",
                "If a 10-minute call works better than email, share any slot that suits you this week and I will send a calendar invite immediately.",
            ],
            signoff_role="Entrepreneurship Cell, IIT Kharagpur",
        ),
    },
    {
        "name": "E-Cell Follow-up 3: Polite Closing the Loop",
        "category": "Follow-Up Sequences",
        "format": "html",
        "subject_template": "Re: Closing the loop | E-Cell IIT Kharagpur",
        "body": _wrap_ecell_email(
            [
                '{Hi|Hello} {{ poc or (name | first_name("there")) }},',
                "I do not want to crowd your inbox, so this will be my last note on this thread for now.",
                "If timelines open up later in the semester for GES, Empresario, or campus collaborations at IIT Kharagpur, feel free to reply here anytime and we would be glad to pick things right up.",
            ],
            signoff_role="Entrepreneurship Cell, IIT Kharagpur",
        ),
    },
]
