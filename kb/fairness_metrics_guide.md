---
title: Guide to fairness metrics for rating audits
short: Metrics guide
note: Plain-language guide to the metrics used in this dashboard.
---

## [FAIR-1] Impact ratio and the four-fifths rule
The impact ratio divides a group's rate of favourable outcomes (here, top ratings) by the rate of the most favoured group. The four-fifths rule comes from the US Uniform Guidelines on Employee Selection Procedures (1978): a rate below four-fifths (0.80) of the highest group's rate is generally treated as evidence of adverse impact. It is a screening rule of thumb, not a legal finding. Smaller gaps can still matter in large groups, and large gaps in very small groups can be due to chance.

## [FAIR-2] Demographic parity difference
The parity difference is the gap, in percentage points, between the highest and lowest group rates of top ratings. It shows how far outcomes differ between groups, but not why. A parity gap can reflect real differences in performance, so it should be read together with a benchmark of actual performance.

## [FAIR-3] Equalised odds: comparing the AI with a reference rating
Equalised odds asks whether the AI makes the same kinds of errors for every group. It needs a reference rating: an independent assessment based on KPIs, documented evidence and a calibrated review, or a manager's rating made without seeing the AI recommendation. The true positive rate is the share of employees rated top in the reference rating whom the AI also recommended for a top rating, and the false positive rate is the share of the remaining employees whom the AI recommended for a top rating anyway. A lower true positive rate for one group means the AI misses that group's strong performers more often. The equalised odds difference is the larger of the two gaps between groups.

## [FAIR-4] Reading gaps between the AI recommendation and the reference rating
When the reference rating rates two groups about the same but the AI recommends lower ratings for one group, the gap most likely comes from the AI's inputs or model. When the reference rating also rates the group lower, the gap may reflect real performance differences or bias in the reference rating itself, and both need checking. The average AI recommendation score minus the reference score for each group shows the size of the AI's own difference in points. A reference rating that was made after seeing the AI recommendation is not independent and cannot show the AI's bias reliably.

## [FAIR-5] Small groups and uncertainty
Rates for small groups move a lot with a few people. This audit reports groups with fewer than 30 people but does not use them to judge fairness. Pool several rating cycles or review these ratings individually before drawing conclusions about small groups.

## [FAIR-6] What the metrics cannot show
Fairness metrics show differences in outcomes between groups. They do not prove discrimination and do not explain causes. Different metrics can disagree, and it is not usually possible to satisfy all of them at once. Findings should lead to investigation of inputs, criteria and process, not to automatic score changes.
