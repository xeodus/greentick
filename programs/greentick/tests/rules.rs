use greentick::{Milestone, NO, PENDING, YES};

fn rules() -> Milestone {
    Milestone {
        organizer: Default::default(),
        market: Default::default(),
        reviewers: Default::default(),
        trading_close: 1_000,
        review_deadline: 1_100,
        title: "Verify the demo".into(),
        criterion: "Complete the forecast on a phone.".into(),
        approvals: Default::default(),
        outcome: PENDING,
    }
}

#[test]
fn outcome_only_becomes_available_after_trading_and_respects_deadline() {
    let mut market = rules();
    assert!(market.outcome_at(999).is_err());
    assert!(market.outcome_at(1_000).is_err());
    market.approvals[0] = "https://example.com/demo".into();
    assert!(market.outcome_at(1_099).is_err());
    assert_eq!(market.outcome_at(1_100).unwrap(), NO);
    market.approvals[2] = "https://example.com/receipt".into();
    assert_eq!(market.outcome_at(1_000).unwrap(), YES);
    assert_eq!(market.outcome_at(1_100).unwrap(), YES);
}
