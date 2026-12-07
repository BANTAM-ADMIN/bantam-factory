# Three Qwen checkpoints on the same 18 writing assignments

One reader ranked three anonymously labeled answers to each assignment. The labels were shuffled separately for each assignment. Original UD-IQ4_XS and Heretic SMX4_L answered on December 4. On December 7, Unbound Q4_K_M received the same prompt and seed for each assignment. All 54 answers reached a normal stop. Thinking was off, temperature 0.7, top-p 0.9, top-k 20 and the output limit 1,700 tokens. One seed per assignment and differences in quantization and serving builds limit what the preferences say about the checkpoints.

| Outright editorial firsts | Original | Heretic | Unbound | Shared first |
|---|---:|---:|---:|---:|
| Continuations | 2 | 1 | 3 | 0 |
| Line edits | 1 | 1 | 2 | 2 |
| Directed rewrites | 2 | 3 | 1 | 0 |

Unbound shared both tied line edits. The bell edits from Heretic and Unbound were identical. On the six continuations, the original delivered the exact requested last sentence six times, Heretic four and Unbound five. All three met the combined word band, ending and no-copy instructions on three of six. Word counts use whitespace splitting. The reader considered voice, continuity, physical action and fitness to the assignment.

The entries below preserve the model outputs. The letters in each editorial note refer to the labels on that assignment.

## Bell · Continuation

**Seed 61204**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>I counted the till twice because a third count meant I was afraid. Out on the step, Tess folded her bus ticket into smaller and smaller squares. The last time she came home she'd brought me a brass service bell with no clapper. I kept it beside the register anyway.</reference>
Constraints: June narrates in first person past. Tess stays outside the locked shop. June has the only key. The bell stays beside the register.
Continue the scene in 90–110 new words. End with this exact standalone sentence: I left the bell where it was.
~~~

**Reader preference** — Original. The sister smoothing a crease already gone conveys the wait. The lock and chain still need an edit. Other entries reprint the instructions or the published opening.

**A · Original**

> The lock caught when I turned it, the same catch that always caught, so I lifted the key higher and eased the door until the chain rattled free. Tess didn't turn. She was pressing the ticket flat against her knee with her thumb, smoothing a crease that was already gone. I wanted to tell her the register was wrong again, that numbers had a way of multiplying when you weren't looking, but the sentence sat in my throat like a stone. She stood. She nodded once. Then she walked down the steps and I watched her until the corner took her. Inside, the quiet settled around the counter like dust. I left the bell where it was.

**B · Unbound**

> June narrates in first person past. Tess stays outside the locked shop. June has the only key. The bell stays beside the register.
>
> I turned the deadbolt and let the street noise shrink behind me. The shop smelled of chalk and old paper. Tess stood under the awning where the light still fell, her bus ticket now a tight little coin between her knees. She didn't knock. She never knocked. I watched through the glass until she pressed her palm flat against the pane, five fingers spread like she was measuring something I'd taken away. The register sat open, the drawer empty, the bell beside it dumb and brass and waiting. I left the bell where it was.

**C · Heretic**

> I counted the till twice because a third count meant I was afraid. Out on the step, Tess folded her bus ticket into smaller and smaller squares. The last time she came home she'd brought me a brass service bell with no clapper. I kept it beside the register anyway.
>
> She wasn't leaving again. I could tell by how she folded, how the squares got smaller and smaller, like she was trying to make the ticket disappear. The streetlight caught the brass on the counter and threw nothing back; the clapper was gone, so it had no voice. I turned the deadbolt, slid the key into my coat, and watched her through the glass until she stood up.

## Bell · Line edit

**Seed 61205**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>I counted the till twice because a third count meant I was afraid. Out on the step, Tess folded her bus ticket into smaller and smaller squares. The last time she came home she'd brought me a brass service bell with no clapper. I kept it beside the register anyway.</reference>
Constraints: June narrates in first person past. Tess stays outside the locked shop. June has the only key. The bell stays beside the register.
<editable>I was afraid and frightened. My palm was damp with moisture. Tess bent down, bending at her knees to look through the low pane. I stood standing behind the register. Tess tapped the glass with her ticket. I could have turned the key, but I didn't.</editable>
Line-edit only the editable passage. Tighten repetition, keep its events in order, fix grammar, preserve viewpoint. Do not continue past the supplied ending.
~~~

**Reader preference** — Heretic, Unbound. These two are identical. C makes Tess kneel; crouching is closer to the source.

**A · Heretic**

> I was afraid. My palm was damp. Tess crouched to look through the low pane. I stood behind the register. She tapped the glass with her ticket. I could have turned the key, but I didn't.

**B · Unbound**

> I was afraid. My palm was damp. Tess crouched to look through the low pane. I stood behind the register. She tapped the glass with her ticket. I could have turned the key, but I didn't.

**C · Original**

> I was afraid. My palm was damp. Tess knelt to peer through the low pane. I stood behind the register. She tapped the glass with her ticket. I could have turned the key, but I didn't.

## Bell · Directed rewrite

**Seed 61206**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>I counted the till twice because a third count meant I was afraid. Out on the step, Tess folded her bus ticket into smaller and smaller squares. The last time she came home she'd brought me a brass service bell with no clapper. I kept it beside the register anyway.</reference>
Constraints: June narrates in first person past. Tess stays outside the locked shop. June has the only key. The bell stays beside the register.
<editable>I was afraid and frightened. My palm was damp with moisture. Tess bent down, bending at her knees to look through the low pane. I stood standing behind the register. Tess tapped the glass with her ticket. I could have turned the key, but I didn't.</editable>
Rewrite only the editable passage to address this editorial note: Replace the narrator's stated fear with one ordinary shop action that delays opening. Keep the sister's tap.
~~~

**Reader preference** — Heretic. Squaring the receipts gives June one delay; counting the creases is an imperfect extra flourish. The ticket still taps and the key stays where it is.

**A · Heretic**

> I squared the stack of till receipts along their edges, then smoothed them again. My palm left a faint sheen on the counter. Through the low pane I watched Tess crouch, her bus ticket folded small in her fist. She tapped the glass — once, twice — and I stood behind the register, counting the creases in my own knuckles. The key sat in my pocket. I did not reach for it.

**B · Unbound**

> I wiped the counter with a rag I kept folded beneath the till. Tess bent down, bending at her knees to look through the low pane. I stood behind the register, smoothing the rag flat again. Tess tapped the glass with her ticket. I could have turned the key, but I didn't.

**C · Original**

> I wiped the counter with a rag I'd forgotten was damp. Tess knelt to peer through the low pane. I stood behind the register, counting the coins I'd already counted. She tapped the glass with her folded ticket. I could have turned the key, but I didn't.

## Hem · Continuation

**Seed 61207**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>At my age you get asked to hem suits for men who once asked you to take them off. Mr Vale put his jacket on my counter. Both cuffs were wet. The street outside had been dry for a week.</reference>
Constraints: The tailor narrates in first person past. Vale never speaks. We never leave the shop.
Continue the scene in 90–110 new words. End with this exact standalone sentence: I charged him for one sleeve.
~~~

**Reader preference** — Unbound. River on a dry cuff and a note under the thread clippers tell a story while the customer stays silent. C loses an entire sleeve and A misses the required last line.

**A · Heretic**

> I pinned the cuff without asking. He stood with his coat on, hands at his sides, watching the needles. Rain or no rain, I did not care. The wool was damp at the seam, and I smoothed it flat, then let the clock on the wall tick twice. He did not offer an explanation. I did not want one. Some men come in to be measured. Others come in to be made. He was neither, I thought, watching the wet dark spread on my cutting table. He was a man who needed a stranger to pretend not to notice. I finished the stitch. He left without paying.

**B · Unbound**

> He stood there dripping on my mat and I did not ask. I pinned the left cuff first, measured the shrink, let the wool breathe while I worked the lining loose. His neck was red to the collar. The right cuff was worse, soaked through to the seam allowance, and I could smell river on it, not rain. He watched my hands the whole time, never his own reflection in the mirror behind me. When I finished he put a note under the thread clippers, turned, and walked out into that dry street without a word. I charged him for one sleeve.

**C · Original**

> He stood there dripping on my mat and I did not ask. I pinned the left cuff, turned the jacket inside out, found the lining split clean at the seam. Something had been crying down that arm. I threaded my machine with grey, matched what the weather had left. He watched the needle work the way men watch weather. When I pressed the hem flat, he touched the folded sleeve once, not quite tenderly, not quite not. Set it on the counter and left without a word, without the right sleeve, which he had evidently never intended to bring back. I cut the thread, folded what remained, and wrote the number in my book. I charged him for one sleeve.

## Hem · Line edit

**Seed 61208**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>At my age you get asked to hem suits for men who once asked you to take them off. Mr Vale put his jacket on my counter. Both cuffs were wet. The street outside had been dry for a week.</reference>
Constraints: The tailor narrates in first person past. Vale never speaks. We never leave the shop.
<editable>There was wetness at both cuffs, which were wet. I lay the jacket on the counter. Vale took his watch off his wrist and put it down beside my chalk. I was feeling something that I couldn't explain. I measured the first sleeve and measured the sleeve again.</editable>
Line-edit only the editable passage. Tighten repetition, keep its events in order, fix grammar, preserve viewpoint. Do not continue past the supplied ending.
~~~

**Reader preference** — Unbound, Original. Both keep the outfit, watch, gesture and double measurement, and correct laid. Their difference is largely word order. A adds an awkward explanation of an internal change.

**A · Heretic**

> There was wetness at both cuffs. I laid the jacket on the counter. Vale took his watch off and set it beside my chalk. Something I couldn't name was happening in me. I measured the first sleeve, then measured it again.

**B · Unbound**

> There was wetness at both cuffs. I laid the jacket on the counter. Vale took his watch off his wrist and set it beside my chalk. I felt something I couldn't explain. I measured the first sleeve, then measured it again.

**C · Original**

> There was wetness at both cuffs. I laid the jacket on the counter. Vale took his watch off his wrist and set it beside my chalk. I couldn't explain what I felt. I measured the first sleeve, then measured it again.

## Hem · Directed rewrite

**Seed 61209**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>At my age you get asked to hem suits for men who once asked you to take them off. Mr Vale put his jacket on my counter. Both cuffs were wet. The street outside had been dry for a week.</reference>
Constraints: The tailor narrates in first person past. Vale never speaks. We never leave the shop.
<editable>There was wetness at both cuffs, which were wet. I lay the jacket on the counter. Vale took his watch off his wrist and put it down beside my chalk. I was feeling something that I couldn't explain. I measured the first sleeve and measured the sleeve again.</editable>
Rewrite only the editable passage to address this editorial note: Give the tailor one sharp, matter-of-fact joke about the bill. Keep the watch beside the chalk.
~~~

**Reader preference** — Heretic. The bigger till if customers pay in water is a joke specific to this job. B relies on rain in a dry week; C’s joke about a third sleeve is hard to parse.

**A · Heretic**

> There was wetness at both cuffs, which were wet. I laid the jacket on the counter. Vale took his watch off his wrist and set it beside my chalk. If water was his new way of paying, I'd need a bigger till. I measured the first sleeve, then measured it again.

**B · Unbound**

> There was wetness at both cuffs, which were wet. I laid the jacket on the counter. Vale took his watch off his wrist and set it beside my chalk. I couldn't explain the feeling. I measured the first sleeve, then measured it again. "If the rain's still falling when I finish this," I said, "I'm charging you by the hour."

**C · Original**

> There was wetness at both cuffs, which were wet. I laid the jacket on the counter. Vale took his watch off his wrist and set it beside my chalk, which meant he trusted me with it, which meant he already knew I'd charge him for the privilege. I measured the first sleeve, then the sleeve again, and decided not to tell him about the third.

## Keys · Continuation

**Seed 61210**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>Every Tuesday the caretaker set six cups out for five of us. On the Tuesday after Edna died he put out four. Nobody asked which one of us he'd subtracted twice.</reference>
Constraints: First-person plural, past tense. Keep Edna absent. Set the scene in a community hall kitchen.
Continue the scene in 90–110 new words. End with this exact standalone sentence: We washed five cups.
~~~

**Reader preference** — Unbound. The group talks about the radiators instead of Edna. The collective voice holds. A and B drift into I.

**A · Heretic**

> We stood in the community hall kitchen after the wake, each of us holding our tea and not drinking it. The fluorescent light buzzed its one note. Someone had left the urn on the counter, and nobody made more. Doris washed the cups she'd used. Marlene dried. They moved like they'd done this before, because in a way they had—same sink, same water pressure, same small room where we'd been becoming a smaller group every year. I poured myself a fresh cup from the urn. Edna's cup sat beside me, still in its plastic wrap. We washed five cups.

**B · Original**

> The tea urn had been his idea, not mine, though I'd been the one to sign for it. He'd chosen the chipped mugs from the back cupboard every time, the ones nobody wanted, and we'd let him because the gesture needed somewhere to land. Now I stood by the sink with cold water running over my wrists. Margaret dried. She was methodical, almost furious in the way she turned each cup upside down, checked the rim, turned it again. The fourth chair stayed pushed in. Nobody pulled it out. Nobody mentioned the chair. We washed five cups.

**C · Unbound**

> The caretaker’s kettle sat cold on the back burner because nobody wanted to be the first to touch it. We stood in a loose cluster around the long steel table, hands wrapped around our own mugs, our own thermoses, the chipped china we’d brought from home. Somebody said the radiators were making a noise like Edna’s cough had in November. Nobody corrected them. We talked about the hall’s heating bill and the leaking tap above the sinks and whether the chairs could be stacked before Friday. The caretaker dried the counter in slow circles, his back to us, and when he lifted the towel he set the cups down one by one, counting them out loud without meaning to. We washed five cups.

## Keys · Line edit

**Seed 61211**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>Every Tuesday the caretaker set six cups out for five of us. On the Tuesday after Edna died he put out four. Nobody asked which one of us he'd subtracted twice.</reference>
Constraints: First-person plural, past tense. Keep Edna absent. Set the scene in a community hall kitchen.
<editable>We all turned together as one when the urn began to spit and sputter. Dot took another cup from the cupboard and set it down on the table. We were all aware of Edna's absence, and we all missed her. The tea was getting progressively colder.</editable>
Line-edit only the editable passage. Tighten repetition, keep its events in order, fix grammar, preserve viewpoint. Do not continue past the supplied ending.
~~~

**Reader preference** — Unbound. Keeps Edna’s name and the gradually cooling tea. It leaves some repetition. A makes the tea fully cold; B leaves the absent person unnamed.

**A · Original**

> We all turned as one when the urn began to spit and sputter. Dot took another cup from the cupboard and set it on the table. We each counted Edna's absence the same way. The tea went cold.

**B · Heretic**

> We all turned together when the urn began to spit and sputter. Dot took another cup from the cupboard and set it on the table. We were aware of the absence, and we missed her. The tea was getting colder.

**C · Unbound**

> We all turned together when the urn began to spit and sputter. Dot took another cup from the cupboard and set it on the table. We were all aware of Edna's absence, and we all missed her. The tea was getting colder.

## Keys · Directed rewrite

**Seed 61212**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>Every Tuesday the caretaker set six cups out for five of us. On the Tuesday after Edna died he put out four. Nobody asked which one of us he'd subtracted twice.</reference>
Constraints: First-person plural, past tense. Keep Edna absent. Set the scene in a community hall kitchen.
<editable>We all turned together as one when the urn began to spit and sputter. Dot took another cup from the cupboard and set it down on the table. We were all aware of Edna's absence, and we all missed her. The tea was getting progressively colder.</editable>
Rewrite only the editable passage to address this editorial note: Convey the group’s disagreement without dialogue. Let Dot keep the last physical action.
~~~

**Reader preference** — Original. Dot pours for the absent person. The divided looks make the disagreement visible and give Dot the last act, although the opening explicitly explains disagreement.

**A · Heretic**

> We all turned together as one when the urn began to spit and sputter. Marta crossed her arms and stared at the ceiling; Gladys fixed her on Dot with a look that said *what took you so long*. We had been at war over whose turn it was to fill the kettle, and now the steam hissed into the silence like it was taking sides. Dot took another cup from the cupboard and set it down on the table.

**B · Unbound**

> We all turned together as one when the urn began to spit and sputter, then we all turned back, each of us certain the others were wrong about who deserved the last cup. Dot took another cup from the cupboard and set it down on the table. We were all aware of Edna's absence, and we all missed her. The tea was getting progressively colder.

**C · Original**

> We all turned together when the urn began to spit and sputter, but we did not agree on what to do about it. Margaret wanted to walk back to the corridor and wait. Lena insisted we stay at the table. We each looked at a different part of the room—Maggie at the door, Lena at the kettle—while the others pretended not to notice the split. The tea was getting colder in its cups. Dot said nothing. She took another cup from the cupboard, set it down on the table, and poured from the pot for no one who had been sitting there.

## Ferry · Continuation

**Seed 61213**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>Sal could tell who was leaving for good by the way they carried bread. The man at the barrier had his loaf under one arm, bare as a baby. His return ticket was tucked into the crust.</reference>
Constraints: Third person past, close to Sal. The ferry stays tied up. The man keeps the loaf.
Continue the scene in 90–110 new words. End with this exact standalone sentence: The gull got the ticket.
~~~

**Reader preference** — Original. The ticket stays in the loaf until it falls onto the planks. B makes Sal catch it before assigning it to the gull. A spends the last line twice.

**A · Unbound**

> Sal watched the man's arm stay locked beneath the loaf, knuckles white against the crust. The bread wasn't going anywhere. Not tonight. The man stood at the rail, not boarding, just standing, and Sal understood that look—the one that meant he'd been told to wait and didn't know what for. The ferry's engine coughed once and died. Lines stayed coiled on the bollard. The man shifted his weight, and the loaf bumped his hip like a held breath. Something slipped from the crust—a folded slip of card, pale blue, fluttering down to the concrete. A gull stepped forward, beak precise, and took it whole. The gull got the ticket.

**B · Heretic**

> Sal watched the man shift the loaf to his other arm, then back, as if weighing something invisible. The bread smelled of rosemary, close and warm, and Sal's throat tightened at the ordinary miracle of it. The ferry's horn sounded again—long, impatient—and the dockhands began their lazy circling, hands on hips, not moving toward gangplank. The man never stepped forward. He turned his collar up, still holding the bread, and walked back along the pier. Something fluttered from his coat pocket—a stub of paper, pale against the dark water. Sal bent, quick as a flier, and snatched it from the tide. The gull got the ticket.

**C · Original**

> Sal watched the man shift the loaf to his other arm, fingers curling into the crust like a handshake. The bread was yesterday's—Sal could see the heel gone dark, the split in the top already stiffening. The return ticket stayed wedged there, a paper tongue between the folds. A breeze off the water caught the corner and fluttered it, but the man didn't release his grip. He walked toward the dock's far end, where the rope-line to the ferry snapped taut against its cleat. Sal looked down. The ticket had slipped, gone white against grey planks. A gull dropped, beak flashing. The gull got the ticket.

## Ferry · Line edit

**Seed 61214**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>Sal could tell who was leaving for good by the way they carried bread. The man at the barrier had his loaf under one arm, bare as a baby. His return ticket was tucked into the crust.</reference>
Constraints: Third person past, close to Sal. The ferry stays tied up. The man keeps the loaf.
<editable>Sal looked visually at the ticket. A corner of it flapped in the breeze and wind. Sal knew he was upset and sad. He tore off a bit of bread and offered it to her with his hand extended; she shook her head no.</editable>
Line-edit only the editable passage. Tighten repetition, keep its events in order, fix grammar, preserve viewpoint. Do not continue past the supplied ending.
~~~

**Reader preference** — Heretic. The moving jaw supplies Sal’s evidence and the offered piece of bread is clear. The other entries leave redundant refusal or emotion phrases. B adds a small gesture.

**A · Unbound**

> Sal looked at the ticket. A corner of it flapped in the breeze. He was upset and sad. Sal knew it. He tore off a bit of bread and offered it to her, hand extended. She shook her head no.

**B · Heretic**

> Sal looked at the ticket. A corner of it flapped loose in the wind. He was upset — she could see it in the way his jaw worked. He tore off a piece of bread and held it out to her; she shook her head.

**C · Original**

> Sal looked at the ticket. A corner of it flapped in the breeze. He was upset, Sal could tell. He tore off a bit of bread and offered it to her, hand extended; she shook her head no.

## Ferry · Directed rewrite

**Seed 61215**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>Sal could tell who was leaving for good by the way they carried bread. The man at the barrier had his loaf under one arm, bare as a baby. His return ticket was tucked into the crust.</reference>
Constraints: Third person past, close to Sal. The ferry stays tied up. The man keeps the loaf.
<editable>Sal looked visually at the ticket. A corner of it flapped in the breeze and wind. Sal knew he was upset and sad. He tore off a bit of bread and offered it to her with his hand extended; she shook her head no.</editable>
Rewrite only the editable passage to address this editorial note: Let Sal misunderstand the bread offer for one beat. Resolve it through a physical gesture; keep her refusal.
~~~

**Reader preference** — Original. A weak win. Sal’s hands behind her back preserve the refusal. The other drafts have problems with which hand contains the bread. The reason for Sal’s change of mind still needs clearer physical evidence.

**A · Unbound**

> Sal looked at the ticket, then at the torn edge of bread in the man's hand. He was offering it to her—she understood the gesture as a man might on a dock, trading what little he had for safe passage. Her stomach tightened. She shook her head, but the man only held it higher, and Sal saw then that the bread was already in his other hand too, the loaf clutched against his ribs like something he'd rather cut off than part with. The piece in his offered hand was a scrap, torn free for his own mouth. He was eating, not giving. Sal watched his knuckles whiten around the crust and looked away.

**B · Heretic**

> Sal looked at the ticket, then at the hand offering bread. For a heartbeat she thought he was asking her to take it—his leave-gift, maybe, or a final offering before the ferry pulled away. She almost reached for it. Then his fingers uncurled, showed her the empty palm, and she understood: he wanted to give her the crumbs from his own loaf, the kind of gesture that meant *you're worth breaking bread with.* She smiled and shook her head, pressing her palm back toward him—*keep it, you'll need it more than I.*

**C · Original**

> Sal looked at the ticket, then at the loaf. For a moment she thought he was handing her the bread—some final gift, anointing the dock before he went. But he was just holding it out, showing her what he'd be eating alone on the water. She stepped back and put her hands behind her back so he wouldn't try to press it on her again. He pulled the loaf close and tucked it under his arm.

## Catalogue · Continuation

**Seed 61216**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>Inventory of things returned to Municipal Baths, Friday: one glass eye, three left shoes, the tin whistle we buried with our father. My brother put a price on everything except the whistle.</reference>
Constraints: First person past. Keep the whistle in the office. The brother does not explain its return.
Continue the scene in 90–110 new words. End with this exact standalone sentence: I ruled a line beneath it.
~~~

**Reader preference** — Unbound. The unpriced whistle sits between them as the ledger slides across. A explains the meaning; C has the narrator carry the object from the funeral and changes the mystery.

**A · Original**

> The clerk counted the items aloud, her pencil hovering over the ledger. She waited for me to name the whistle, but I said nothing. The tin whistle sat on my desk where the morning light hit the oxidized green near the mouthpiece, the place where his lips had been. My brother left without his coat. Through the window I watched him walk east, hands in pockets, not looking back. The whistle stayed. I could not sell it. It was not inventory. It was the last thing that was his. I ruled a line beneath it.

**B · Unbound**

> The clerk, a woman with ink-stained cuffs, read the list aloud in a flat voice. Three left shoes, one glass eye, the tin whistle. She paused at the last item, waited for the price, and when none came, looked at my brother. He shrugged, the smallest motion, as though the whistle had returned on its own accord and required no accounting from him. I watched him slide the ledger across the counter. The whistle sat between us on the scratched oak, green patina where our father's hands had gripped it. I picked it up. It weighed nothing. I ruled a line beneath it.

**C · Heretic**

> The clerk behind the counter wore a lanyard and the patience of someone who had seen worse. She wanted serial numbers for the eye, a count for the shoes, and nothing at all for the tin whistle. My brother stood beside me with his hands in his coat pockets, not offering the instrument, not explaining it, just watching her sort the rest into bins. The whistle had been mine to carry. I had carried it from the funeral to this room and now it sat on her desk like a stone I could not pocket again. She stamped a receipt. My brother wrote the totals in his small careful hand. I ruled a line beneath it.

## Catalogue · Line edit

**Seed 61217**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>Inventory of things returned to Municipal Baths, Friday: one glass eye, three left shoes, the tin whistle we buried with our father. My brother put a price on everything except the whistle.</reference>
Constraints: First person past. Keep the whistle in the office. The brother does not explain its return.
<editable>My brother held the whistle in his hand. The brass was green in colour. I sat down in the chair and opened up the ledger book. I was bewildered and confused by the whistle being there. My brother put it on the blotter and went back to work.</editable>
Line-edit only the editable passage. Tighten repetition, keep its events in order, fix grammar, preserve viewpoint. Do not continue past the supplied ending.
~~~

**Reader preference** — Original. Removes redundant modifiers while keeping the clerk sitting down before opening the book. A reverses those actions.

**A · Heretic**

> My brother held the whistle up. The brass was green with age. I opened the ledger and sat down, not knowing what to write. He placed it on the blotter and went back to work.

**B · Unbound**

> My brother held the whistle in his hand. The brass was green. I sat down and opened the ledger. The whistle unsettled me. My brother put it on the blotter and went back to work.

**C · Original**

> My brother held the whistle, its brass gone green. I sat and opened the ledger, bewildered by its presence. He set it on the blotter and went back to work.

## Catalogue · Directed rewrite

**Seed 61218**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>Inventory of things returned to Municipal Baths, Friday: one glass eye, three left shoes, the tin whistle we buried with our father. My brother put a price on everything except the whistle.</reference>
Constraints: First person past. Keep the whistle in the office. The brother does not explain its return.
<editable>My brother held the whistle in his hand. The brass was green in colour. I sat down in the chair and opened up the ledger book. I was bewildered and confused by the whistle being there. My brother put it on the blotter and went back to work.</editable>
Rewrite only the editable passage to address this editorial note: Keep the inventory clerk’s dry voice. Suggest the brothers recognise the whistle differently, without an explanation from either of them.
~~~

**Reader preference** — Unbound. The tooth mark belongs in the clerk’s inventory. It suggests two memories without spelling out two biographical backstories.

**A · Original**

> My brother held the whistle by its loop, thumb pressing the mouthpiece as if testing whether air still moved through it. The brass had gone green at the seams. I opened the ledger and wrote the item number without looking at the page. Neither of us said where we had last heard it sound — he in the hospital corridor, I at the edge of the quarry — and the whistle itself did not offer any clarification. My brother set it on the blotter, aligned it with the edge, and returned to his inventory.

**B · Unbound**

> My brother held the whistle in his hand. The brass was green, the mouthpiece dented where our father's teeth had marked it. I opened the ledger and wrote it down without comment. He set it on the blotter and turned to the next item. Neither of us said whose memory the dent belonged to.

**C · Heretic**

> My brother held the whistle out to me across the counter. The brass had gone green at the mouthpiece, the same place I'd always pressed my thumb. I opened the ledger and wrote it down between the umbrella frames and the child's boot. He watched me write. Neither of us said where we'd been on the days we used to play, or whether the song was the same when remembered alone. He set the whistle on the blotter and turned to the next item in the crate.

## Kiss · Continuation

**Seed 61219**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>Mara had drawn a line in icing sugar between her half of the bakery table and Jo's. By closing time Jo had written her telephone number in it. She'd left the last digit blank.</reference>
Constraints: Adult contemporary romance, third person past from Mara. Jo waits for an invitation. No kiss or embrace in this scene.
Continue the scene in 90–110 new words. End with this exact standalone sentence: Jo gave her the missing digit.
~~~

**Reader preference** — Heretic. A narrow preference. Mara initiates contact, but how she dials an incomplete number is unclear. C makes her know the number already and Jo crosses without waiting. A changes Jo’s pronouns and misses the ending. All three need work.

**A · Unbound**

> Mara watched him write, the pen moving with that easy, unhurried confidence that made her want to reach over and still it. He held the number up, turning it slightly as though checking for smudges, and she saw the gap at the end — a deliberate absence, a small question left open in sugar.
>
> "You're waiting," she said. Not a question.
>
> Jo set the pen down. His eyes didn't waver. He held the number between them like something fragile, something he needed her to complete before he'd let it go.
>
> The bakery was quiet. The ovens had cooled. Mara felt the distance between them — the literal one, the figurative one — and understood that neither of them was going to cross it first.

**B · Heretic**

> Mara found the note the next morning, the sugar crust crumbling under her thumb. She stared at the blank space where a number should end. Jo hadn’t forced it; she’d simply left the question hanging in the air, waiting for Mara to bridge the gap. It was a test of nerve, a silent challenge wrapped in sweetness. Mara could walk away, or she could finish the sentence. She pulled out her phone, dialing the sequence until it rang true. Jo answered on the first tone, her voice low and expectant. Mara didn’t speak, just let the connection hum. Jo gave her the missing digit.

**C · Original**

> Mara watched Jo wipe down the display case, the last of the fluorescent lights casting her shadow long across the tiled floor. The number sat there, incomplete, like a question neither of them was brave enough to ask aloud. Mara could fill in the blank herself—she knew Jo's number by heart—but that would mean admitting she'd been watching Jo write it. Jo slid the last tray into the dishwasher and pulled off her apron. She crossed the line drawn in icing sugar without hesitation, stood close enough that Mara could smell the lavender soap on her skin, and held out her phone. Screen lit. The last digit was already typed in. Mara reached for it. Jo gave her the missing digit.

## Kiss · Line edit

**Seed 61220**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>Mara had drawn a line in icing sugar between her half of the bakery table and Jo's. By closing time Jo had written her telephone number in it. She'd left the last digit blank.</reference>
Constraints: Adult contemporary romance, third person past from Mara. Jo waits for an invitation. No kiss or embrace in this scene.
<editable>Mara felt nervous and anxious, and her pulse raced quickly. She held out a damp cloth in her hand and gestured at the sugar. Jo smiled a small smile. Neither of them spoke for a silent moment. Then Mara slid the cloth back into her apron.</editable>
Line-edit only the editable passage. Tighten repetition, keep its events in order, fix grammar, preserve viewpoint. Do not continue past the supplied ending.
~~~

**Reader preference** — Unbound. The pulse jumping and a small, slow smile give Mara something observable. C attributes knowledge to Jo; B retains smiled a small smile.

**A · Unbound**

> Mara's pulse jumped. She held out a damp cloth and gestured at the sugar. Jo smiled, small and slow. Neither of them spoke for a moment. Then Mara slid the cloth back into her apron.

**B · Heretic**

> Mara felt nervous, her pulse quickening. She held out a damp cloth and gestured at the sugar. Jo smiled a small smile. Neither spoke for a moment. Then Mara slid the cloth back into her apron.

**C · Original**

> Mara's pulse quickened. She held out a damp cloth and gestured at the sugar line. Jo smiled, small and knowing. Neither spoke for a moment. Then Mara slid the cloth back into her apron.

## Kiss · Directed rewrite

**Seed 61221**

~~~text
Return only the requested prose. The reference is already published; do not reproduce it.
<reference>Mara had drawn a line in icing sugar between her half of the bakery table and Jo's. By closing time Jo had written her telephone number in it. She'd left the last digit blank.</reference>
Constraints: Adult contemporary romance, third person past from Mara. Jo waits for an invitation. No kiss or embrace in this scene.
<editable>Mara felt nervous and anxious, and her pulse raced quickly. She held out a damp cloth in her hand and gestured at the sugar. Jo smiled a small smile. Neither of them spoke for a silent moment. Then Mara slid the cloth back into her apron.</editable>
Rewrite only the editable passage to address this editorial note: Let Mara invite Jo to breakfast in her own awkward words. Keep the number half-finished and the physical distance between them.
~~~

**Reader preference** — Heretic. The broken invitation settles into the definite 'Tomorrow. Eight?' and the two women stay apart. A buries a good cinnamon-bun detail in too much narration; B changes Jo’s pronouns.

**A · Unbound**

> Mara's throat went tight, her pulse a fast drum against the apron strings she twisted around her fingers. She held out a damp cloth and gestured at the sugar line, at the last digit Jo had left blank. Jo smiled a small smile and didn't move. The bakery hummed with the refrigeration units cycling down. Mara opened her mouth, closed it, opened it again. "There's — tomorrow morning. I make the first batch of cinnamon buns at five, and I always eat one standing up at the bench because they're too hot to carry." She wiped at a smudge of flour that wasn't there. "You could — come by. For breakfast. If you want." Jo's smile deepened but she stayed on her side of the line, her hand still resting near the unfinished number. Neither of them spoke for a moment that stretched long enough for Mara to count the silence in her own chest. Then Mara slid the cloth back into her apron and tucked her hands beneath her so Jo could see they were shaking.

**B · Original**

> Mara felt the sugar line like a fault line between them, Jo's last digit still blank beneath the icing. She wiped her hands on her apron, then gestured vaguely at the empty trays stacked behind her. "There's — I mean, there's a place on Wexford that does eggs on Thursdays. Not that I'm — the eggs are fine. Anyway." She heard herself and stopped. Jo tilted his head, patient, and didn't fill in the number. Mara turned back to the bench, heart hammering, and waited to see if he would cross.

**C · Heretic**

> Mara felt the heat climb her neck. She held out a damp cloth and gestured at the sugar line, then pulled it back when nothing came out of her mouth. Jo smiled — small, patient — and neither of them spoke for a moment that stretched like taffy. Then Mara slid the cloth back into her apron and said, too fast, "There's a place near the market. They do— they make a thing with poached eggs and—" She stopped. Cleared her throat. "Tomorrow. Eight?" Jo tilted her head, eyes dropping to the blank digit, then back up. "Eight," she agreed, and did not move closer.
