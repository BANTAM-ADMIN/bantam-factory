# Four Unbound agents in a writing room

For two complete chapters I preferred **one Unbound writer with high thinking**. On the telephone cursor my favorite version came from **a planner, one writer and two independent readers**, all with thinking off. Four co-writers gave the hall chapter its best line about lost wages, but the final scene placed the same move at two different times.

| Assignment | Workflow | Final words | Revisions | Model calls | Output tokens | Seconds to finished workflow | Reviewers accepted |
|---|---|---:|---:|---:|---:|---:|---|
| Hall, target 1,400 | Four co-writers | 2,044 | 2 | 19 | 14,685 | 185.0 | No |
| Hall | Planner, writer, reader, critic | 1,807 | 2 | 10 | 10,816 | 139.4 | No |
| Hall | Solo high | 2,249 | 0 | 1 | 12,628 | 202.4 | Separate editorial read |
| Fresh darkroom, target 1,000 | Four co-writers | 1,546 | 2 | 19 | 13,429 | 167.4 | No |
| Fresh darkroom | Planner, writer, reader, critic | 1,541 | 2 | 10 | 10,108 | 129.4 | No |
| Fresh darkroom | Solo high | 1,248 | 0 | 1 | 6,597 | 88.3 | Separate editorial read |
| Telephone, 180–260 words | Planner, writer, reader, critic | 201 | 0 | 4 | 827 | 13.2 | Yes |
| Harbor, 320–450 words | Planner, writer, reader, critic | 472 | 2 | 10 | 3,341 | 47.4 | No |
| Harbor from fixed outline, 320–450 | Planner, writer, reader, critic | 479 | 2 | 10 | 3,602 | 97.2 | No |

The chapter room runs were timed one at a time, including review. The original solo high hall measurement shared the GPU with three other high requests; the fresh solo high and off controls started together. Other workstation activity slowed part of the short-scene series. Throughput, latency and editorial choices apply to these observed runs. An internal accept score is independent of my choice as a reader. [Run data](writing-room-results.json)

## What survived editing

In the hall, the four-author draft made a genuine loss tangible: “The work doesn’t shrink. The pay does.” Its readers spotted receipts that appeared in multiple pockets and redundant screen tests. The final chapter still promised to move the screen at quarter to seven and described doing it after the choir finished at half past seven. The specialists’ manuscript was shorter, but both groups’ bookings shrank to six-to-seven and the screen would never be moved. The solo high version preserved the shared ninety minutes, the paid shift and Del’s undertaking to do the moving himself.

The fresh darkroom scene gave the reader a physical test. The first print must develop, reveal a child in a mirror and be destroyed. The second print must protect the child while preserving the subject’s flour-covered hands and raised elbow. In the four-author chapter, Mae tears the first sheet while it is still undeveloped. The specialists correctly developed and tore it, then quietly suggested who the child’s mother was after establishing that the women didn’t know. Solo high handled the sequence and gave Kit meaningful authority over the caption. It still needed a technical edit and wrote beyond the ideal endpoint. The solo off self-review confidently described tearing a sheet even though its own text never tears it. Both solo off controls accepted their first drafts without revising. [Reader notes and protocol](writing-room-results.json)

At the unfinished telephone line, the specialist writer supplied an insertable sentence, two audible knocks, an identified jack, the correct viewpoint and 201 words. I would cut the last sentence about capping the pencil to end exactly on the mark. This was the only room to satisfy its hard length and all its reviewers. The guided harbor room inserted a claim that the manuscript passed all editorial checks into the manuscript itself. Another room spoke a fee of fourteen, then wrote the digits “Four. One.” A confident read-through did not catch the reversal.

## How to interpret the trial

All four agents used the same Qwen4-35B-A3B-Unbound Q4_K_M model through four local llama.cpp slots. The specialist planner passed a note to one writer; a continuity reader and a fiction editor independently read the whole draft. In the co-writing room the first author generated one shared four-part beat sheet. Four authors wrote adjacent sections concurrently, without seeing the neighbors’ draft, then read the entire assembled chapter from four editorial perspectives. The fourth writer integrated the feedback. Both rooms allowed up to two revisions. All room roles used thinking off. This is an offline prose experiment. Bantam’s shipping code swarm verifies JavaScript artifacts through a separate workflow.

I shuffled the labels before ranking manuscripts. I had already read some baselines and inspected the co-writing handoffs, so those comparisons were only partially blinded. The fresh book did not use the results of previous runs. The self-review control reused each solo off manuscript and could spend up to two additional revisions. Each room was sampled once. The two chapters support trying one author with deliberate reasoning for continuity-heavy prose and trying independent readers on bounded insertions. They cannot establish an advantage for an all-high four-writer room, a group that pitches four whole drafts, or a full-length novel. [Trial data](writing-room-results.json)

## Manuscripts

The two chapters below were written from synthetic book briefs. Each entry contains the final user-visible manuscript.

### Hall bookings

<details>
<summary>Solo high</summary>

Del knelt on the boards and laid the two receipts out one above the other, then pressed a pencil across each corner so the draught from the door wouldn't take them. Same room. Same hour. Six to half past seven, printed in the same small type by the same desk, the hall's name at the head of both in the same faded ink.

Olive crouched down opposite him with her arms folded, which was what she did instead of putting her hands in her pockets.

"Read the second one aloud," she said.

"Six to half past seven."

"And the first?"

"Six to half past seven."

"Then one of you is wrong."

"Neither of them is wrong. The calendar's wrong. It's only got one room in it."

She looked at the receipts rather than at him. "The office has sold the same ninety minutes twice and called it two bookings."

"The office has been given one room and a book and told to fill it."

"That is a great deal of sympathy for a man who keeps the kettle on."

Del turned the pencil a quarter turn so the point faced her. "It's not sympathy. It's that I'm the one who'll be standing in the middle of it."

Olive straightened, went to the end of the room where the folding trellis stood propped against the stacked trestle tables, and dragged it out by the top rail. It came away easier than it should have, the hinges loose with years of being opened and shut by whoever locked up last. She set it upright. He took the far end and walked it out into the middle of the floor, and they stood it up in the strip of afternoon light that came through the high window, cork face turned toward the wall the club had marked, lattice face toward the door.

"Stand there," Del said. "Where you'd put your music. Where you'd actually be."

She went, and stopped, and adjusted her shoulder by an inch because the light was in her eyes. Del walked to the other side of the screen and stood still.

She tracked him with her head. "That's a grille," Olive said. "That's a garden gate with ambitions."

"It stops the eye."

"It stops the eye for about four feet and then it hands the eye straight back. I can see your shirt. I can see the second button from the top. I can see that your lace is undone."

Del looked down. It was.

"From where I'd be conducting," she said, "I would watch you cross this room every time you went for the kettle, and so would every person in the choir, and half of them would mention it to me afterwards."

"Then don't look at me."

"That is not how eyes work, Del. That is not how any of this works." She put her hand flat on the top rail and pushed, and the frame rocked on its feet and stayed where it was. "It's a screen. It's an honest one. It just isn't private."

He crouched and ran his thumb along the cork face, where the pins would bite, and then along the other side, where they would slide off. "The cork takes pins. The lattice doesn't. So whatever you put over this has to go on the cork side, and it has to stay there."

Olive was already walking to the corner where she had left her holdall. She came back with her hand inside it and drew out a roll of cloth as long as her arm, and unwound it across her forearm, and Del sat back on his heels because he recognised it at once. White. Old white, the kind of white that had stopped pretending. Elastic all the way round the hem, gathered and gathered again, softened into a rope by however many washes she had put it through. One corner had a stitch in it that was neater than the rest, done by hand at some point and not recently.

The choir's backdrop. She had brought it to every hall she had ever conducted in and hung it from whatever the venue had, and Del had once spent ten minutes on a stepladder finding out that it didn't.

She held the top edge up against the trellis and let it fall, and the elastic pulled the cloth in at the corners and made it bow in the middle.

"It's not a curtain," Olive said.

"No."

"It's a backdrop. The choir uses it when the room has to stop being a room and start being somewhere else. It has a job, and the job is not dividing a hall in half on a Tuesday because the office has lost its mind."

"I know what the job is."

"Then you know I'm lending it, not giving it." She was still holding it up, and her thumb moved over the mended corner twice, which she did when she was arguing with herself. "And I want it on the record that I know the difference."

"Recorded."

She let the cloth drop against her leg and stood there a moment with her hand on the rail, and Del watched her decide, because he could watch it happen. She had a no coming. He could hear it in the shape of her next breath. Then she said, "It goes up. Cork toward the club. If they can't see us, they can't comment on us."

"Right."

"And who moves it?"

That was the part he had been holding under his tongue like a stone. Del stood, and his knee cracked, and he did not mind. "I'm not taking the half past five shift."

Olive's head came up. "The setup shift."

"The setup shift. The chairs out, the tables down the wall, the heating on, the room ready for whoever's first."

"That's paid."

"I know what it is."

"You're giving up money to win an argument about a screen."

"I'm not giving it up to win anything. If I'm there at half past five I'm setting out a room that isn't mine yet, and I'm doing it for someone else's ninety minutes. If I'm there at quarter to six I'm the one who puts the screen where it goes and takes it where it goes next, and I'm doing it for both of them." He picked up one of the receipts and folded it in half and put it in his pocket, then thought better of it and unfolded it and smoothed it back on the floor. "The hall doesn't pay me to be somewhere at half past five. It pays me to be somewhere when it matters."

"That," Olive said, "is a great deal of dignity for a man who has given up money."

"There's no audience. That's rather the point of it."

She laughed once, through her nose, and went to get the pins.

They put the sheet up together. Del turned the frame so the cork faced the club's side of the room and pinned the cloth to it, big-headed pins, driven through the elastic and into the cork at an angle so the pull went down and in rather than out. Olive held the corners. The hem dragged. She lifted it and he took up the slack and pinned again, and by the time the top rail was covered the sheet hung in a long white plane with the elastic bunching at the bottom like a gathered skirt.

"Now," Del said. "The door."

He went and pulled the exterior door open, all the way, the way that door had to be pulled because the frame had dropped. The draught came in low and across the room, and the sheet bellows out, and the middle panel's feet skidded on the worn strip of paint where the boards had gone slick, and the whole frame walked two inches toward the wall. The hem caught, dragged, and came up with grit and a curl of something that had once been tape.

Olive said, "Oh, that's bad."

Del let the door shut and went and knelt by the feet. "There. That's the snag. It's not the screen, it's the air. That door is a sail with a handle on it, and every time anyone goes in or out with their arms full, the screen takes it." He pressed his palm flat on the floor by a foot. "And the feet are on the slick strip, so they go instead of gripping."

"Can you fix it or are we going to spend the evening telling each other about it?"

"Yes."

He fetched what the hall kept for exactly this and nothing else. The rubber doorstops that lived behind the exterior door because someone had once propped the fire door with them and never put them back. A tin of clothes pegs from the store cupboard, the kind with springs gone soft. A roll of tape.

The correction took nine minutes and Del timed it without meaning to. First he laid a strip of tape at the heel of each foot, so the frame could go back on the same line every time it was put up, by eye or by luck. Then he wedged a doorstop behind each outer foot, rubber to wood, so the feet bit instead of skating. Then he took the pegs and gathered the hem up two inches at the door end and pegged it to itself, so the cloth cleared the floor and could not drag and could not pick up anything. Last, he pulled one pin from the top corner of the middle panel and left a loose triangle of sheet hanging free, and the air went through the gap instead of pushing the frame.

He tested it three times. Door open, door shut, door shoved with his hip the way the club's people would shove it with a track case in both arms. The frame did not move. The loose corner flapped and slapped and stayed loose.

"Right," Del said. "Now the move."

He put his hand on the top rail and pushed. The first attempt lifted, because the hem still caught at the far end. He re-pegged it, went back, and pushed from the hinge end with one hand, and the frame travelled across the boards on its feet with the sheet hanging behind it like a towed banner, and settled onto the tape with a sound that was only wood meeting wood.

Del looked at the clock over the door. "Forty seconds."

Olive crossed her arms. "You've made a promise to a number now."

"I've promised a minute. Forty is margin."

"Margin for what?"

"For the door being held open by someone who didn't see me coming."

She looked at the screen, then at the pencil writing on the floor eleven feet from the wall, STATION END in a hand that was not hers and not his, and then at the tape at the feet of the frame, which sat just clear of it.

"So the station end stays where they wrote it," she said. "In front of the cork."

"In front of the cork. They get their wall and their line and they never see over the top, because there's nothing to see over."

"And we get the other side, and the chairs, and the folding, and the part where I can turn around without being watched."

"You get the other side."

Olive reached out and took the loose corner of the sheet, and folded it in, and pegged it, and handed the tin back to him without being asked. "I take the pins out at the changeover. I hand them to you in the tin, not in my hand, because I will drop them."

"Tin's fine. Tin's better."

"You move the frame. Both ways. Twice, inside the ninety, and you do it before anyone's got a chair down."

"Before anyone's got a chair down."

"And you're here at quarter to six."

"Quarter to six. I'm not leaving until the tables are back against the wall and the floor's gone over."

She glanced at the clock again, and then at the door, which was shut, and behind it a street that had not yet delivered anybody. "They're not here."

"No."

"Not the choir, not the club, nobody with a track case or a folder or an opinion."

"Not yet." Del picked up the pencil from between the receipts and set it in the tin with the pins, and capped the tin, and put it on the top rail where she could reach it. "They'll be through that door in about twelve minutes, and the room will be split, and neither of them will have to look at the other one for an hour and a half."

Olive rolled the spare length of sheet from the floor and put it back in her holdall, and pulled the straps tight, and stood with her hand on the flap a moment longer than she needed to.

"Then get the doorstops ready," she said. "For the second time."

"I'll have them ready."

"And Del." She went to the far end, to the side that would be hers, and stopped where she had stood before, and did not look at him this time. "Thank you for the money you didn't take."

He picked up the two receipts, squared them, and put them in his pocket, and went to unlock the door early, because that was the job, and the job was his now.

</details>

<details>
<summary>Planner, writer, reader and critic</summary>

Del smoothed the two receipts flat on the floorboards, one for the choir, one for the railway club, the perforations already split between them. The pencil line still read STATION END eleven feet from the wall, and the chalk dust from Tuesday's setup had settled into the grain around it like a second layer of dirt he hadn't bothered to sweep.

"Six to half seven," Olive said, crouching beside him with her forearms on her knees. "Both of you."

"Both of us." He tapped the choir receipt with one finger. "You paid for the slot. They paid for the slot. Neither fee is refundable once the door opens."

"I know what the terms say, Del."

She wasn't asking. She was waiting, the way she always waited when she wanted him to say the next thing first. He'd married her for eight years and still couldn't always tell whether that waiting was patience or arithmetic.

He stood, went to the folding trellis leaning against the north wall, and dragged it out by its bottom rail. The panels came free with the familiar knock of hinges loosening, each section swinging on its pin until the whole thing lay flat enough to work. One face was bare pine, the other faced with cork tiles the colour of weak tea, the kind a bulletin board manufacturer used when they wanted something that looked intentional but cost less than real cork. The trellis was six panels wide, each about three feet across, joined by piano hinges that had never been oiled and now complained every time he shifted one.

"Stand behind it," he said.

Olive straightened and walked to the far side. Del lifted the trellis, set its feet on the floor, and angled it so the cork face pointed toward where the choir would set their chairs. The gaps between panels were narrow but real, half an inch of open air where the hinges didn't quite meet, and through those slits you could see the outline of her shoulders, the dark hem of her cardigan, the way she shifted her weight from one foot to the other.

Del walked around to the other side. "Can you see me?"

"Barely. Just the edge."

"And I can see you."

She turned her head, and through the gap she caught his eye for a half second before the pine edge swallowed it again. "It works as a divider. Not as a screen."

"No." He ran his hand along the top rail. "The choir needs to feel like they've got a room. The railway club needs to not feel like they're performing for an audience. Half an inch of visibility between sessions is going to make both groups self-conscious."

Olive crossed her arms. The cardigan was grey wool, the cut of it familiar enough that he'd stopped cataloguing where it came from. "So what do we do? One room, one door, no second space, and two groups who both think they own the evening."

"I can't change the bookings. You can't change the bookings."

"I'm not talking about the bookings."

They stood there, the bare trellis between them like a question neither of them wanted to answer alone. The hall smelled of floor wax and the faint sweetness of the old radiator pipes, and outside the single window the streetlight was already on, its orange wash falling across the parking lot where neither a minibus nor a model railway case had appeared yet.

Olive exhaled through her nose. Then she said, "I have a sheet."

Del waited.

"A white fitted sheet. Full double. I use it as a backdrop when the choir does the carol service at St. Anne's. It's mine, it's clean, and it's wide enough to cover the whole trellis if I stretch it."

"That's your property."

"It's a sheet, Del. It's cotton. It's not going to expire between six and seven."

He looked at the trellis, then at her. The sheet would solve the visibility problem. It wouldn't solve the weight problem. "Let me test it first."

"You haven't even seen it."

"I know what a fitted sheet does under its own weight. The elastic is cut for a mattress, not a six-foot rail. Stretched over pine it pulls at the corners, and the trellis hinges are already loose. If you drape a double sheet across six panels, the fabric pulls, and the panels swing."

"Then we fix the hinges."

"Maybe."

She held his gaze for a moment, and something passed between them that wasn't quite argument and wasn't quite agreement, just the recognition that they were still capable of solving things together, even if the things they were solving had once been larger than a sheet of cotton and a wall of pine.

"Go get it," he said.

She left through the exterior door, and Del heard her footsteps on the concrete path outside, then the rustle of a bag, then the door closing again. She came back carrying a bundled rectangle of white fabric, the kind of thing you'd pull from a linen closet on a Saturday morning and fold without looking. She set it on the floor beside the trellis and unfolded it. The sheet was indeed full double, the elastic hem still tight, the cotton bright under the hall's single overhead bulb.

Del picked up one end and held it against the trellis. The fabric draped past the bottom rail, past the feet, pooling slightly on the floor. He walked to the other side and looked through the gaps. The sheet blocked everything. No visibility, no self-consciousness, no half-seen silhouette making the railway club feel like they were being watched.

"It works," he said.

"Then it works."

But as he let go, the sheet's weight pulled the second panel inward. The hinge, already dry, groaned, and the panel swung a full degree off its axis, opening a gap that hadn't been there before. The sheet sagged on that side, and the corner caught on a raised grain of the pine where the elastic was under maximum tension, and Del felt the fabric resist before he saw the tear: a small rip, maybe two inches, right at the corner where the elastic band had pulled tightest against the weave.

Olive saw it too. She stepped forward, her hand reaching for the sheet but not touching it. "That's new."

"The hinge gave." He crouched, turned the panel, and looked at the pin. The metal was dull, the hinge barrel loose in its screw holes. "This panel carries more load than the others because it's the one that faces the door. Every time someone brushes past, it shifts. The screws back out."

"So we tighten them."

"Maybe. Or we weight the gap." He stood, went to the supply shelf by the kitchenette, and came back with two of the metal bookends the choir had donated last year, the heavy cast-iron kind shaped like open books. He set one against the base of the shifted panel, wedging it so the hinge couldn't swing, and placed the other on the opposite side for balance. The panel held. The sheet hung straight.

"Better," Olive said.

"Better isn't fixed." He tested the panel with his finger, and it didn't move. "The bookends work for tonight. After tonight, I need to rehang the panel or replace the screws with something longer."

"You're taking the setup shift."

It wasn't a question. Del knew the schedule better than anyone: his paid shift started at five, gave him an hour to arrange chairs, wipe the boards, set the trellis, and have the room ready before either group arrived. If he gave that up, he'd be coming in at five-forty, unpaid, and he'd be the one responsible for moving the trellis and sheet between the choir's session and the railway club's session, all within the ninety-minute booking window.

"I can't change the bookings," he said. "But I can move the screen."

"Between six-thirty and seven?"

"Between six-thirty and seven. The choir finishes at seven. The railway club starts at six. Wait." He paused, doing the math in his head. "Both start at six. Both end at seven. That's the problem. They're simultaneous."

Olive's face didn't change, but her shoulders tightened, a small adjustment, the kind she made when she was recalculating. "Then we need the screen in place before six, and it stays in place. The choir on one side, the railway club on the other. No moving."

"No moving means the sheet stays draped, the bookends stay wedged, and neither group touches the trellis."

"Neither group touches the trellis."

"And the tear?"

Olive looked down at the corner of the sheet, the small rip where the fabric had caught. "I can pin it. I travel with a sewing kit. Two minutes."

She pulled a small tin from her bag, the kind that held needles and thread and a couple of safety pins, and knelt on the floor. Her fingers moved quickly, folding the torn edge under, inserting a pin, smoothing the cotton flat. Del watched her work, the way she bit her lower lip when she was concentrating, the way her dark hair fell forward over her shoulder and she didn't push it back.

"Done," she said, standing. The tear was invisible now, the pin hidden in the fold.

Del walked around the trellis, checked the bookends, tested the panels one by one. They held. The screen was solid, the sheet taut, the room divided into two halves that neither group would need to acknowledge.

"You coming in at five-forty?" Olive asked.

"Five-forty. I'll set the trellis, drape the sheet, wedge the bookends. You make sure the choir doesn't move anything. I'll make sure the railway club doesn't move anything."

"They won't know the trellis is there."

"Then they'll walk into it."

She almost smiled. Almost. "I'll tell them. I'll tell them the screen stays. I'll tell them not to touch it."

"And I'll tell them the same."

They stood on opposite sides of the sheet, the cotton between them, and Del felt the weight of what they'd just agreed on: not a solution, not a fix, not the kind of thing that would make the hall's finances work or the bookings stop conflicting. Just a night. Just a sheet and two bookends and a trellis that complained when you looked at it wrong.

But it was something.

"Five-forty," Olive said.

"Five-forty."

He watched her leave through the exterior door, her footsteps fading on the concrete, the hall quiet behind her. The single bulb overhead buzzed, the radiator pipes ticked, and the sheet hung between the two halves of the room like a promise neither of them had said out loud.

Outside, the streetlight burned orange. No minibus. No railway case. No choir, no club, no audience. Just the hall, the trellis, and the white sheet waiting for six.

</details>

<details>
<summary>Four co-writers</summary>

Del set the two receipts on the floor beside the pencil line, one for each booking, and straightened without looking at his own hands. He crouched, lined them up so the printed time slots faced up side by side, six to seven thirty against six to seven thirty, and held two fingers over the overlap until the numbers matched exactly. Olive knelt across from him, pressed the corner of her receipt flat, and read the pair the way you read a weather warning.

"Same ninety minutes," she said. "Both paid. Both ours."

"Both ours."

He stood. The trellis was folded against the wall where he'd left it after the last choir session, two panels hinged, cork facing the room. He unlocked the fold and walked it out across the polished boards, the metal feet whispering, and propped it upright at the room's midpoint. Eleven feet from the wall it stood, a thin lattice of silver bars with brown cork pressed to one face.

"Stand there," he said, nodding toward the far end where the choir would set up their chairs.

Olive moved to the spot, arms loose at her sides. She looked at the trellis, then past it, then back. Through the gaps between the metal bars she could see the wall, the floor, the pencil mark. She could see him, too, standing on the other side.

"That's a screen," she said, "not a wall."

"I know what it is."

"The choir will be visible through the gaps. Every cough, every turned page, every person who stands up to stretch." She tilted her head. "The railway club will see them every time they lean over the track."

Del crossed his arms. The trellis was the only partition the hall had. He'd used it before, angled along one side to block the storage corner, but never as a full divider across the room's width. The gaps were the problem. He'd known that when he picked it up. He'd known it because the cork side faced only one way and the bars left space between them, and because the hall had no curtain rail, no second door, no other room to send either group into.

He watched Olive's gaze shift. It went past the trellis, past the far wall, toward the supply shelf where the white fitted sheet lived, folded in a flat cotton bundle she'd brought herself. She'd mentioned it once, offhand, that it was hers, that she'd had it made for a church performance years ago, that it blocked light and sight completely. He hadn't asked her to bring it tonight. He hadn't asked because asking meant admitting the trellis alone wouldn't work, and admitting that meant starting a conversation neither of them wanted before six.

But she was looking at it now. He watched her look at the sheet instead of the trellis, watched her mouth move slightly, the way it did when she was adding something up before she said it out loud.

Olive had her hands on the folded sheet but not lifting it, the way you touch a stove before you commit. Her thumb pressed the cotton edge flat against her palm. The trellis stood three feet from her, cork side facing the wall Del had marked, and through the slats she could see the far corner of the room where the choir would stand.

"It's mine," she said. Not defensively. Just stating a fact she'd been carrying for weeks and hadn't found the right shelf to put it on.

"I know."

"I don't donate it to the building. It goes home with me every time. Ironed, folded, hung in my closet." She finally lifted it, and the white cotton caught the overhead fluorescent and held it, a soft block of brightness. "If I put it over your trellis, I control it. I take it off. I decide when it goes back in the bag."

Del nodded. He'd known she owned it. He'd known she'd fought for that ownership once, in the early weeks of the separation, when the hall's supply box had been emptied into a storage unit and she'd driven across town on a Saturday morning to reclaim three items she'd considered hers. The sheet had been one. The pins had been another.

"Then it's yours to put and yours to take," he said. "I'm not touching it unless you hand it to me."

She exhaled through her nose, a small sound that was almost a laugh at something he hadn't said but meant. She unfolded the sheet partway, holding it up against the trellis to gauge the coverage. It would close the gaps. It would make the room two rooms, or close enough.

"The choir stands on the cork side," she said. "The railway club sets up on the open side. If I drape this over the top, it hangs down both faces."

"Then we pin it to the cork. The hall has pins in the supply box. I've used them for notices."

She looked at him, and for a moment neither of them moved. The sheet hung between them, catching light, and the room was quiet in the way only empty halls get quiet, with that hollow, padded silence that makes you aware of your own breathing.

"There's something else," Del said. "I've got a setup shift booked for tonight. Paid. Six to seven thirty, same as the booking. Chairs out, whiteboard up, floor wiped, keys back in the box, signature on the council sheet. I've done it for years."

Olive's grip on the sheet tightened. "You're charging them for that?"

"No. The council pays me for the shift. If I give it up, they don't owe me for any of it, and I still do all of it, because the shared booking means I'm here at quarter to seven pulling a trellis and a sheet and a layout board without waiting on a keyholder. The work doesn't shrink. The pay does."

"You lose the pay."

"I lose the pay."

She was looking at him differently now. Not with warmth exactly, but with the particular attention of someone recalculating a sum. "You don't have to do that."

"I know I don't." He picked up one of the receipts from the floor, folded it along the perforation, and set it in his shirt pocket. "But the hall needs someone who'll be here at quarter to seven, pulling a trellis and a sheet and a layout board without asking permission. That someone might as well be me."

Olive wrapped the sheet around her forearm, holding it like a flag she'd decided to plant. "Okay," she said. "The sheet is on the table. Your shift is gone. Now show me it works."

Del pinned the sheet's top edge along the cork face, one pin every hand's width, the kind with wide coloured heads that sat in the hall's supply box beside a roll of parcel string and three dead torches. The cork bit and held. Then he knelt at the base and found the trouble the drape had hidden: the trellis legs, bare aluminium, stood on the polished boards with nothing to grip. He pushed the panel from the choir side and the whole frame slid four inches sideways, sheet and all, the top edge tearing a diagonal crease down the cotton.

"Weight's fine," he said. "The floor's the problem."

Olive crouched beside him, one hand flat on the board to still it. "The rubber feet from the choir stands. The ones that came in the bag with the music rests."

They found the bag behind the stacked trestle tables, four black caps the size of saucers, each with a shallow dish to seat a leg. Del pressed one onto each trellis foot, turned it until the rubber bit, and felt the panel stop travelling under his palm. He pushed again, harder, from the choir side. The trellis held. The sheet stayed where the pins put it, the cotton hanging plumb from the top rail to six inches above the floor, the cork face gripping every head without tearing.

He tested from the railway side too. The sheet blocked the view entirely. No gaps, no sightline, no way for the choir's pianist to catch the eye of anyone setting out track sections on the far side.

"Those feet are the right diameter," Olive said. She was still crouching, her fingers tracing the pin line along the cork edge without pressing. "They've been in that bag since March."

"Then they've been waiting for this."

"Or we've been waiting for them."

Del stood and wiped his hands on his thighs. The sheet hung clean. The trellis stood firm. The snag was gone, corrected with what the hall already owned, and the arrangement held under weight and pressure from either side. He stepped back and looked at it: a white curtain across the room, the cork behind it doing its quiet work, the rubber feet invisible under the aluminium legs. It was not elegant. It was not permanent. But it stood, and it would hold through ninety minutes of either group's noise.

Olive rose too, brushing dust from her knees. She looked at the sheet, then at the trellis, then at Del, and said nothing for a moment. The hall was quiet around them, the afternoon light flat through the front windows.

"Here's the sequence," he said. "Choir finishes at seven thirty. I strip the screen and sheet from their side, fold the trellis flat, carry it to the railway end, and reset the caps. That gives me maybe four minutes if I don't trip over extension leads."

Olive was already holding the sheet's lower corner where it hung free on her side. "I'll take it off the pins first. If I leave it to you, you'll pull a pin and bend it, and then the hem catches and tears." She tested the corner between her fingers, not quite a test of fabric, more a test of whether the moment would hold still. "I'll hand you the folded trellis. You carry."

"Four minutes." He said it again, quieter, to himself more than to her, then louder. "Four minutes is enough."

She nodded once, and he registered that the nod was not about yoga. It was the same nod she gave in committee meetings when a motion passed and she wanted it on record that she'd seconded it without enthusiasm.

"Then run it," she said. "Now, not at half past seven with someone breathing down your neck."

Del pulled the first pin out with his thumbnail and dropped it into his palm. Olive worked the rest free in sequence, left to right, the coloured heads clicking into her cupped hand, and folded the sheet in thirds along its own seams until it was a flat white packet the size of a hymn book. Del swung the trellis shut, the hinge folding the two panels together with a sound like a book closing, and carried it the eleven feet to the far wall where the railway club would set their track. He set the folded frame down, knelt, and seated each rubber cap back onto the aluminium feet, turning them until the rubber bit. Olive followed with the sheet and draped it over the top rail, and he handed her the pins one at a time, and she set them along the cork edge at the same hand's width she'd used before.

"Two fifty," Del said. He'd been watching the clock by the door the whole time.

Olive pressed the last pin flat and straightened. "Then you've got a minute and ten to lose your temper."

"I won't."

"You will at some point this week."

She buttoned her coat, not fast, not slow. She picked up the receipt that was still on the floor, the one he hadn't pocketed, folded it into the one she'd already taken from her own coat, and put both in her breast pocket.

"Yours is in my pocket," she said. "If I forget, you'll remind me."

"I always remind you."

The clock by the door read 5:22. Neither of them moved toward the exterior door. The sheet hung plumb between them, pins glinting along the hem, and the hall waited for two groups that had not yet arrived.

</details>

### Darkroom

<details>
<summary>Solo high</summary>

The strip was pre-cut, four inches by one, and it was the only paper in the room nobody had planned to spend.

I laid it on the easel bed with the long side across the image and put my palm over the lens.

"Say the numbers," Kit said.

"Two. Four. Eight."

"You always start low."

"I always start low."

I pulled my hand away for two seconds, slid the strip half its width under the same patch of negative, and gave it four more. The last quarter took eight. Three wedges on one finger of paper, and the entire decision riding on which end of it looked like flour.

Developer down the long edge, tray rocked twice, the smell coming up off the surface like something waking. I tipped the stop bath over it and held the strip up under the red bulb, turning it so the light ran across instead of into it.

Kit came and stood close enough that her shoulder brushed mine. She didn't touch it. She has never once touched anything before the second time she looked at it.

"The middle holds," she said. "The hands hold."

"The flour holds. Grain in the knuckles." I tilted it the other way. "Go longer and the mirror goes."

"Goes how?"

"White. Empty. No child in it."

"Then don't go longer."

"That's the plan."

"You'll want to."

"I'll want to."

She laughed at that, low, through her nose, the way she used to when I got a tool spec wrong and then admitted it. "Eight seconds at the far end is too much. Six."

"Five and a half."

"Six."

"Six," I said, and wrote nothing down, because there was nothing to write it on and because she would only ask to see the note.

I took the first full sheet out of the box by the corners, slid it into the easel, and registered the left edge until both of June's hands sat inside the window, the flour raised on them like frost on a window she had never cleaned. Kit stood at my left and did not move the easel. She watched the blade line up with the edge of the frame and then said, "There. Both of them."

"Both of them," I agreed, and exposed it at six.

The print came up grey and then not grey. June came up out of the paper the way she only did in silver, mid-laugh, head tipped, one shoulder lifted, both hands open over the pie with the flour still on her wrists. And high on the right, bright as a hole burned in the paper, the mirror, and inside the mirror the small dark shape of a child with one arm up.

Kit made no sound. She reached past me, took the tongs out of my hand, set the print in the tray, and turned it toward the bulb. Then she turned it away again. Then she turned it back.

"There she is," she said.

"That's the problem."

"That's the whole problem." Kit set the tongs down on the edge of the tray rather than in it, which in her meant something. "Put it back under."

I put it back under. She watched me square it to the easel again, and then she said, "Crop the right."

"Say it and I'll do it."

She named a line, roughly where the mirror began, and I ran the right blade in to it and held my hand flat over the gap so we could both see what was left. The blade came across June's raised elbow. Not the tip of it. The point of the elbow, the bone of it, the part of her that was doing the laughing with.

Kit looked at the cut for about four seconds.

"Put it back," she said.

I put the blade back out. She looked at the print once more, at the child, at her mother's elbow, at the flour, and her jaw set in the particular way it did when she had already decided and wanted me to watch her do it.

"Nobody hangs that," she said.

I picked the sheet up, folded it once across the mirror so the child went into the crease, and tore it. Then again, the other way. I dropped both halves into the developer tray, where they went grey and soft and stayed there, and Kit watched them sink without being asked to.

"Two left," she said.

"One left."

I went to the shelf and took the black card the negatives had come in, the stiff kind that eats light, and cut a shape out of its corner with the print scissors, the ones that only ever touch paper. It came out the size of a thumbprint and the size of a thumbnail at once, because the mirror was small and the child inside it was smaller.

Kit held it. That was the arrangement neither of us stated: she stood over the easel with the card pinched between two fingers, arm locked, and I crouched under the head and moved it. Left. Not there. Down a hair. Up. The edge of the card ran along the bright curve of the mirror and touched nothing else, and when I slid the second sheet into the easel and registered the left edge again, both hands were still inside the window and the elbow was still whole, and the card sat on the paper above the mirror like a thumb over a wet line.

"Hold it," I said. "Don't breathe on it."

She didn't. I pressed the timer with my heel against the stand and counted the six under my breath, and when it finished I lifted the card away and Kit's hand dropped to her side so fast it made a sound against her thigh.

Developer. Stop. Fixer. Then the wash, and the safelight left on, and the print safe to handle, floating face up in the final tray with the water moving it slightly at the edges.

We both looked down at it at the same time. Neither of us said anything for a while. The mirror was a blank, smooth bright shape high on the right, the same brightness as the light on the wall behind her, and it read as a patch of sun coming through a window nobody had photographed, and there was nothing in it at all.

Kit put two fingers in the water and lifted the print by opposite corners until it stood up between us, dripping, and held it there.

"Both hands," she said.

"Both hands."

"The elbow."

"The elbow."

She let it lie back down. Then she said, "Hang it. All of it, the way it is. It's yours to hang."

"And the wall label?"

"I write it." She said it lightly and meant it completely, the way she meant things when she had decided to hand them over instead of argue about them. "I write the caption. You print. That's the deal."

"That's the deal."

She reached in, took the print by the corners again, and carried it to the rack at the far end where the others were not yet. She waited for the worst of it to drip off the bottom edge, then clipped it at the top corners, straight, and stepped back far enough that her hip touched the wall. She smoothed the lower edge flat with the pad of one finger, twice, and then took her hand away and did not put it back.

</details>

<details>
<summary>Planner, writer, reader and critic</summary>

I picked up the pre-cut strip. It was narrow, maybe two inches wide, the kind of offcut you get when you trim a negative for contact printing, and it had been cut from the same emulsion batch as the full frame. June's floury hands ran along the left edge. The mirror sat on the right, small and convex, holding whatever stood behind her that day.

"You want me to time it or do you want me to think about it?" Kit said from the doorway.

"You want me to talk or do you want me to print?" I said. "Pick one."

"I'm talking. You print."

I slid the strip into the easel's channel, aligned it under the enlarger head, and set the timer. Three segments: four seconds, eight, twelve. I'd burned the first half of the strip at four, then closed the aperture down and done eight on the middle, then twelve on the tail. The strip would show me where the tonal curve broke, where the highlights held texture and where the shadows clogged.

The red bulb hummed. I worked in the dark the way you work in a room you've known since childhood, by muscle and memory. The timer clicked. I pulled the strip, dropped it into the developer tray, and watched the image bloom. June's hands came up first, the flour dusting them bright against the dark of her apron. The mirror filled in last, a small white ellipse, and inside it, faint but unmistakable, the shape of a child.

I fixed the strip, rinsed it, and laid it on the ledge under the safelight to read. The four-second segment was thin, the hands gray and flat. The eight-second segment had body, the flour catching the light without blowing out, the texture of the apron visible in the folds. The twelve was too dense, the shadows choking. Eight seconds on the full sheet. I wrote it on the notepad by the sink in grease pencil: 8s, f/8. Then I dropped the strip into the waste bin under the sink. It was a reading, not a print.

Kit had come closer. She was standing behind my left shoulder, close enough that I could smell the coffee on her breath, the faint starch of the scarf she wore even in the darkroom. She looked at the ledge where the strip had been, then at me.

"That's her hands," Kit said. "Those are her hands."

I didn't answer. I was already reaching for full sheet one.

I loaded it into the easel, emulsion side up, aligned the negative so June's left edge, the edge with both hands, sat flush against the registration guide. I set the timer for eight seconds. The enlarger head descended, the circle of light fell across the paper, and I opened the shutter. Eight seconds. I closed it, lifted the head, and carried the exposed sheet to the developer tray with the tongs, sliding it face down into the chemical.

The image rose. June's face first, the laugh lines, the open mouth mid-laugh. Then the hands, flour-white against the dark cloth. Then the mirror. The child was there, clear now, a small face in the convex glass, looking out at whoever held the camera. Not June. Not Kit. Someone else. A child whose name neither of us knew.

I pulled the print from the developer, dropped it into the stop bath, then the fixer. It was safe now, stable, but still wet. I carried it to the ledge above the sink and held it up under the safelight so we could both see.

The child was there. Small, dark-haired, turned slightly to the side, but present. Identifiable. A face you could point to and name.

Kit's jaw worked. She didn't reach for the print. She didn't touch it. She just looked at it, and then at me, and then back at the print.

"No," she said.

"Her hands were never the point," Kit said. Her voice was flat. Not angry. Something worse. Resigned, the way you sound when you've already had the argument in your head a hundred times and the answer is always the same. "You know that."

"I do," I said. "And the hands are in it. Both of them."

"And the child."

"The child is in the mirror. It's a detail. It's part of the frame."

"It's part of her life. It's not part of the exhibition." Kit crossed her arms. The scarf shifted on her shoulders. "You don't know who that child is. I don't know who that child is. We put it on a wall and someone will ask, and we won't know, and it will feel like we stole something."

I set the print down on the ledge. I looked at it. The child was small, a smudge of dark hair, a pale profile in the convex curve. Not a stranger. Not a ghost. Just a child, caught in a mirror, laughing because her mother was laughing.

I picked up the print. Both hands, flat, gripping the top and bottom edges. "Then it stays in the dark," I said.

I looked at Kit one more time. She didn't flinch. She didn't look away.

I tore it.

The wet paper gave with a sound like a breath let out slowly. I tore it in half, then quarters, then I let the pieces fall into the waste bin under the sink. They landed with soft, wet slaps, the emulsion catching the safelight for a moment before they settled.

Sheet two. I pulled it from the stack, the last full sheet we had. I held it up, checked the surface for dust, and loaded it into the easel. Same alignment. June's hands flush against the left guide.

Then I reached into the box of oddments and pulled out a sheet of black cardboard, blank and uncut. I held it up against the negative under the safelight, measuring the mirror's position, and took it to the cutting mat by the sink. The mirror sat high on the right side of the frame, above June's shoulder, no more than an inch and a half across in the negative's scale. I needed to cover just that area. Not the whole right edge, because a full right-edge crop would cut off June's raised elbow, and Kit would reject that too. The elbow was part of the laugh, part of the gesture, part of why the photograph worked.

I cut the mask with the scalpel on the cutting mat by the sink. Small, deliberate strokes. I cut a rectangle just large enough to block the mirror, with a notch on the left side so it could sit flush against the negative carrier without creeping inward. I test-fit it over the negative, checked the alignment under the safelight, and confirmed that both hands, the flour, the apron, the elbow, all of it remained clear. Only the mirror was blocked. A small black rectangle, no bigger than a stamp.

I placed the mask on top of the negative in the carrier, emulsion side down, so the cardboard blocked the lens's path to that corner of the frame. The light would fall on the paper everywhere except where the mask blocked it. The mirror would not print. The child would not appear.

I set the timer for eight seconds. I opened the shutter. The enlarger hummed, the fan whirred, and the red bulb held its steady, bloody glow. Eight seconds. I closed the shutter, lifted the head, and carried the exposed sheet to the developer tray.

The image came up slowly. June's face, the laugh, the flour on her hands. The apron, the table, the kitchen behind her. The mirror was there, but it was blank, a smooth white shape with no child inside it. Just glass. Just a reflection of light, nothing more.

Kit leaned over my shoulder. We both looked at the print as it developed, the image deepening, the tones settling. The hands were sharp, the flour bright, the elbow raised in mid-gesture. The mirror was empty.

Kit reached toward the print without touching it. Her fingers stopped an inch above the elbow, hovered there, traced the air along the line of the raised arm down to the wrist, the hand, the flour. She checked the mirror next, the blank white shape, and then the left edge, both hands, every mark accounted for. She pulled her hand back.

Kit was quiet for a long time. The darkroom was just the hum of the fan and the drip of the stop bath.

"I'll let it hang," Kit said. "If it goes on the wall, I write the caption. I write it myself. You don't touch it."

"I wouldn't dream of it," I said.

She nodded. She reached out and took the print from the ledge, her fingers careful, holding the edges the way I'd learned to hold them, never touching the image. She carried it to the drying rack by the window, the one with the wires strung tight and the little clips that looked like clothespins but weren't. She opened the clips, slid the print onto the wire, and closed them. The wet paper pressed flat against the line, the image dark and sharp against the white border.

</details>

<details>
<summary>Four co-writers</summary>

The strip was already in my left hand, the pre-cut sliver narrow enough that one pass of the timer would tell me everything. I'd loaded it myself before Kit came in, and the exposure numbers were in my fingers the way a song gets stuck behind your teeth. F/8, eleven seconds, a base print I'd pulled off the same negative three years ago when June was still alive and standing in the corner of the darkroom eating cigarettes behind the fixer.

I slid the strip into the easel under the negative, checked the borders against the registration marks I'd scratched into the corner of the board with a needle, and let the timer run. The red bulb did nothing. It just sat there, a low warm eye in the ceiling, turning everything the color of a mouth inside a closed envelope. The enlarger hummed. Eleven seconds is long enough to hear the tap drip and the radiator tick and Kit's breath catch once when she leaned too close to the head.

"Too dark on the flour," Kit said.

"It's the hands. They're bright. Everything else is going to be soft."

"Then make the hands bright."

I pulled the strip out with the tongs, dropped it into the developer tray, and rocked the tray once. The image came up the way it always does, slow at the highlights, then all at once, like a face surfacing in a bath. The pie was there. The flour on June's knuckles was there, bright and grainy, exactly the way it had been in the room the day the shutter clicked. And high on the right, small and warped in its own glass, the mirror held the child.

I let the strip sit. I watched the child hold the mirror. Then I tilted the tray and read the tonal values on the sliver under the safelight, the way you'd read a barometer. The flour on the knuckles was dense, a bright granular white with clear separation from the midtone of the dough. The shadows under the table edge held detail without going flat. The wall behind June was a soft, even grey with no blowout. Eleven seconds at f/8 was giving me the density I needed on the hands without losing the midtones in the room. I'd take that number straight to the full sheet.

"That's the density I need on the hands," I said. "That's the base."

Kit didn't answer right away. She was looking at the easel where I'd already squared the next sheet, full sheet one, the good paper, the only kind left after this. I lowered the head. I focused by eye, the way I always did, because the grain of the negative told me when the edges were sharp and I'd trusted that grain longer than I'd trusted most people. I set the timer for eleven seconds and let the light fall.

Kit came around the side of the enlarger and looked down at the easel.

"No," she said. "The mirror. She can still see her."

I pulled the undeveloped sheet from the easel, folded it once along the fold where the mirror sat, and tore. The emulsion cracked along the crease with a sound like dry leaves. The left half carried June's face and her left hand; the right half held the elbow, the mirror, the wall. I dropped both halves into the sink.

Kit was still standing at the bench, arms folded. "You're going to mask it." Not a question.

"Local mask. Just the mirror." I found a straight edge on the black paper and felt for the scissors in the drawer next to a utility knife with a cracked handle. The blade dragged. Black paper always does, a sound like a fingernail pulled across teeth.

I cut a second piece, narrower, and held it up under the safelight to check the curve along one edge. The mirror was convex, so the shape had to follow the glass, not fight it. I trimmed until the cut edge described a shallow arc that would sit just outside the rim of the reflection without eating into the wall behind it.

Kit came around the easel to look. "That's a big patch over the glass."

"It's the glass. The mirror's in the glass."

"You're cropping the room."

"I'm cropping the mirror." I held the mask against the easel window, aligning the arc with where the mirror sat in the projected frame. Both of June's hands stayed clear, the left one flat on the pie crust, the right one raised with flour across the knuckles. The elbow above the right hand, the bent line of the arm, every bit of it outside the mask's edge.

Kit leaned closer. Her breath moved a strand of hair off her forehead and she didn't fix it. "Show me the hands."

I shifted the mask a millimeter left. The left hand, fully open, flour dusting the wrist. "And the elbow."

She looked. I watched her decide. Her jaw unclenched a fraction.

"Fine," she said. "The elbow's there."

I slid the mask into the enlarger head, between the negative and the lens, and adjusted the clamp so the arc held its position over the mirror's place in the frame. The easel window showed the projected image: both hands, the raised elbow, the pie, the laugh line at June's mouth. The mirror's position was blank black, masked out, a small opaque absence in the upper right.

Kit straightened up and uncrossed her arms.

I flipped the timer and lowered the enlarger head. The red circle settled on the easel, sharp at the edges, and I held my breath for the count. Eleven seconds. The mechanism clicked off and I lifted the head clear before the afterglow could fog the corners.

The print went into the developer tray face-down. I slid it with the tongs, gentle, let the chemistry take. The image came up the way it always does: first the shadows, then the midtones, then the brights blooming outward from the paper's white. June's face appeared first, that laugh already in the creases at her eyes. Then her shoulders, the apron, the table edge.

Kit leaned over my shoulder. I could feel her breathing through the hair at my neck.

"Wait," she said. "Wait. The hands."

The left edge resolved. Both hands, flour-caked, pressing into the pie dough, every ridge and dusting visible in the tonal range. The raised elbow on the right, the forearm angled up from the table.

"And the mirror," Kit said. Her voice had changed. Quieter.

I tilted the tray so the light caught the wet surface at an angle. The mirror was gone. Where it had been, high on the right wall of the frame, the paper held a clean, even grey. No reflection. No child. Just the wall behind where the mirror would have hung, rendered in the same soft gradation as the rest of the background.

Kit straightened up. She looked at the print lying in the tray, then at me, then back at the print. Her jaw worked once.

"The hands are there," she said. "Both of them. And the elbow."

"Both of them," I confirmed.

She was quiet for a long moment. The developer dripped off the tongs where I'd laid them across the tray's rim. Then she spoke, and her voice was steady, the way it went steady when she was making a decision she'd already made.

"I'll let you exhibit it," she said. "But I'm writing the caption myself."

"Your words," I said.

"Your print. My mother. I write what she is." She reached past me and pulled the print from the tray, held it up by one corner with the tongs, and studied it one more time in the red light. I watched her slide it through the fixer, then the rinse, the chemistry locking the image in place so it wouldn't fade. She worked with the same precision she used for everything, the same careful hands she'd gotten from June.

I held the tongs out to her at the edge of the rinse dish, gripped at the top corner where the emulsion was dry enough to take the pressure without marking it. She took them. Her fingers closed over mine for a half second, just enough to transfer the weight, then released. The tongs clicked softly as she lifted the print free of the water. A single drop fell from the lower edge and hit the benchtop with a sound too loud for the room.

Kit carried it across the darkroom to the drying rack. The wire lines ran parallel under the red bulb, already strung with nothing. She positioned the print against the leftmost line, centered it the way a printer centers a sheet, and reached for a clothespin from the jar clipped to the rack's end frame. Her thumb pressed the spring, the jaw opened, she hooked it over the top corner of the print and the wire, and let go. The pin snapped shut.

I stood at the sink and watched. The print hung there, dripping into the red light. June was laughing. Her hands were floury and open on the pie, and the space where the mirror had been was clean grey, even and unbroken.

</details>

### Telephone insertion

> a signal from you. Tap the receiver twice against the shelf. I want to hear it through the line so I know which lamp on this board is yours."
>
> A pause, then the double knock arrives in my earpiece, close and sharp, two raps that carry the hollow ring of a handset struck against a hard surface. I count under my breath. Two. The lamp above jack fourteen flickers once and holds steady, a warm amber dot in the row of dark ones. I trace the column with my finger until I find the number stamped on the brass plate beneath it. Fourteen.
>
> "That's you," I say. "Fourteen lit when you tapped."
>
> I pull the pencil free from the clip and make a small cross beside the number on the wake-up slip, the kind of mark I'd make on any routine call, except this one has already come through twice under the same number. I hold the pencil over the paper a moment longer than I need to, then press the graphite down until the cross is dark and deliberate. Two taps, one lamp, one slip that shouldn't exist twice. I cap the pencil and set it back in the clip.
