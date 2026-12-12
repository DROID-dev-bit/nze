import { Component, computed, signal } from '@angular/core';

export interface StakeholderCardData {
  roleTitle: string;
  companyName: string;
  logoSrc: string;
  logoAlt: string;
  addressLines: string[];
  phone: string;
  email: string;
  website?: string;
  websiteLabel?: string;
  appointmentDate: string; // DD-MM-YYYY
  contractPeriodDays: number;
}

export interface StakeholderViewItem extends StakeholderCardData {
  daysLeftLabel: string;
}

@Component({
  imports: [],
  selector: 'app-homepage',
  styleUrl: './homepage.css',
  templateUrl: './homepage.html',
})
export class Homepage {
  private readonly pmcData = signal<StakeholderCardData>({
    roleTitle: 'PROJECT MANAGEMENT CONSULTANT',
    companyName: 'M/s. Siddi Shakthi Projects',
    logoSrc: '/SSP_emblem.png',
    logoAlt: 'PMC Logo',
    addressLines: [
      'No: 93/31, Asha Nivas, T G layout, Ittamadu,',
      'Banashankri 3rd Stage, Hosakerehalli post,',
      'Bangalore - 560085',
    ],
    phone: '+91 080 43008989, 9845725070',
    email: 'sspnj2001@gmail.com',
    appointmentDate: '24-07-2026',
    contractPeriodDays: 730,
  });

  private readonly epcData = signal<StakeholderCardData>({
    roleTitle: 'EPC CONTRACTOR',
    companyName: 'M/s. Dineshchandra R Agrawal Infracon Pvt. Ltd.',
    logoSrc: '/DRA_emblem.png',
    logoAlt: 'EPC Logo',
    addressLines: [
      'No. 401, The Grand Mall, S.M. Road, Ambawadi,',
      'Ahmedabad - 380015, Gujarat, India',
    ],
    phone: '91 - 79 - 2630 9789, 9687617789',
    email: 'drainfra89@gmail.com / ps.cmd@draipl.com',
    website: 'http://draipl.com',
    websiteLabel: '://draipl.com',
    appointmentDate: '06-06-2026',
    contractPeriodDays: 730,
  });

  readonly stakeholders = computed<StakeholderViewItem[]>(() =>
    [this.pmcData(), this.epcData()].map((item) => ({
      ...item,
      daysLeftLabel: this.calculateDaysLeft(item.appointmentDate, item.contractPeriodDays),
    }))
  );

  private calculateDaysLeft(appointmentDate: string, periodDays: number): string {
    const [day, month, year] = appointmentDate.split('-').map(Number);
    if (!day || !month || !year) {
      return '—';
    }

    const msPerDay = 1000 * 60 * 60 * 24;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const start = new Date(year, month - 1, day);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + periodDays);

    const diffDays = Math.ceil((end.getTime() - today.getTime()) / msPerDay);
    return diffDays > 0 ? `${diffDays} days` : '0 days (Expired)';
  }
}