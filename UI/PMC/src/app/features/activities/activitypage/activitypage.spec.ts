import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Activitypage } from './activitypage';

describe('Activitypage', () => {
  let component: Activitypage;
  let fixture: ComponentFixture<Activitypage>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Activitypage],
    }).compileComponents();

    fixture = TestBed.createComponent(Activitypage);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
